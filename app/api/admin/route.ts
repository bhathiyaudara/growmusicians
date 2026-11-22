import { randomBytes } from "node:crypto";
import { z } from "zod";
import { start as startWorkflow } from "workflow/api";
import { auth } from "../../../auth";
import { db, ensureAdminBootstrap, ensureUserSchema, mergeSoundCloudAccountInto } from "../../../lib/db";
import { hashPassword } from "../../../lib/password";
import { executeAction, executeActionBatch, TerminalActionError } from "../../../lib/scheduled-action";
import { accessFor, profileSchema, setting, soundCloud, SoundCloudError } from "../../../lib/soundcloud";
import { runScheduledActions } from "../../../workflows/scheduled-actions";

export const maxDuration = 60;

const hour = 3600_000;
const day = 24 * hour;

const idField = z.string().trim().min(1).max(200);

const adminInput = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("create-user"),
    email: z.email().max(200),
    password: z.string().min(8).max(200),
    firstName: z.string().trim().max(100).optional(),
    lastName: z.string().trim().max(100).optional(),
    country: z.string().trim().max(100).optional(),
    isAdmin: z.boolean().optional(),
  }),
  z.object({ op: z.literal("toggle-verify"), userId: idField }),
  z.object({ op: z.literal("toggle-admin"), userId: idField }),
  z.object({ op: z.literal("toggle-suspend"), userId: idField }),
  z.object({ op: z.literal("reset-password"), userId: idField, password: z.string().min(8).max(200) }),
  z.object({ op: z.literal("delete-user"), userId: idField }),
  z.object({ op: z.literal("sync-account"), accountId: idField }),
  z.object({ op: z.literal("sync-all-accounts") }),
  z.object({ op: z.literal("transfer-account"), accountId: idField, targetOwnerId: idField }),
  z.object({ op: z.literal("disconnect-account"), accountId: idField }),
  z.object({ op: z.literal("delete-account"), accountId: idField }),
  z.object({ op: z.literal("run-action"), actionId: idField }),
  z.object({ op: z.literal("cancel-action"), actionId: idField }),
  z.object({ op: z.literal("delete-action"), actionId: idField }),
  z.object({ op: z.literal("retry-failed") }),
  z.object({ op: z.literal("cancel-all-planned") }),
  z.object({ op: z.literal("prune-actions") }),
  z.object({ op: z.literal("clear-ratelimit") }),
]);

const fail = (error: string, status = 400) => Response.json({ error }, { status });

async function requireSuperAdmin() {
  const ownerId = (await auth())?.ownerId;
  if (!ownerId) return { error: fail("Sign in first.", 401) };
  await ensureUserSchema();
  await ensureAdminBootstrap(ownerId);
  const caller = await db.user.findUnique({
    where: { id: ownerId },
    select: { id: true, isAdmin: true, suspended: true },
  });
  if (!caller || caller.suspended || !caller.isAdmin) {
    return { error: fail("Super admin access required.", 403) };
  }
  return { caller };
}

async function syncAccount(id: string) {
  const token = await accessFor(id, true);
  const response = await soundCloud(token, "/me").catch(async (error) => {
    if (!(error instanceof SoundCloudError && error.status === 401)) throw error;
    return soundCloud(await accessFor(id, true), "/me");
  });
  const profile = profileSchema.parse(await response.json());
  await db.connectedSoundCloudAccount.updateMany({
    where: { urn: profile.urn },
    data: { name: profile.username, followers: profile.followers_count ?? 0, avatar: profile.avatar_url },
  });
}

export async function GET() {
  const gate = await requireSuperAdmin();
  if ("error" in gate) return gate.error;

  await ensureUserSchema();
  const now = Date.now();
  const cutoff24h = new Date(now - day);

  const [users, rawAccounts, actions, groups, windows, reposts24h, likes24h] = await Promise.all([
    db.user.findMany({
      select: {
        id: true,
        email: true,
        emailVerified: true,
        verificationCode: true,
        passwordHash: true,
        firstName: true,
        lastName: true,
        country: true,
        marketingEmails: true,
        isAdmin: true,
        suspended: true,
        _count: { select: { accounts: true } },
      },
      orderBy: [{ isAdmin: "desc" }, { email: "asc" }, { id: "asc" }],
    }),
    db.connectedSoundCloudAccount.findMany({
      select: {
        id: true,
        ownerId: true,
        urn: true,
        name: true,
        followers: true,
        avatar: true,
        access: true,
        expiresAt: true,
        updatedAt: true,
        owner: { select: { email: true, firstName: true, lastName: true } },
        _count: { select: { actions: true } },
      },
      orderBy: [{ followers: "desc" }, { name: "asc" }],
    }),
    db.scheduledAction.findMany({
      take: 300,
      orderBy: { id: "desc" },
      include: {
        account: {
          select: {
            id: true,
            name: true,
            ownerId: true,
            owner: { select: { email: true } },
          },
        },
      },
    }),
    db.scheduledAction.groupBy({
      by: ["status"],
      _count: { _all: true },
    }),
    db.apiWindow.findMany({
      where: { key: { in: ["soundcloud-general", "soundcloud-pause"] } },
    }),
    db.scheduledAction.count({
      where: { kind: { in: ["Repost", "Unrepost"] }, triedAt: { gte: cutoff24h } },
    }),
    db.scheduledAction.count({
      where: { kind: "Like", triedAt: { gte: cutoff24h } },
    }),
  ]);

  const statusCounts = {
    Planned: 0,
    Running: 0,
    Completed: 0,
    Failed: 0,
    Skipped: 0,
    Cancelled: 0,
  };
  for (const row of groups) {
    statusCounts[row.status] = row._count._all;
  }

  const generalWin = windows.find((item) => item.key === "soundcloud-general");
  const pauseWin = windows.find((item) => item.key === "soundcloud-pause");
  const generalActive = Boolean(generalWin && generalWin.resetsAt.getTime() > now);
  const pauseActive = Boolean(pauseWin && pauseWin.resetsAt.getTime() > now);

  type AccountOwnerInfo = {
    accountId: string;
    ownerId: string;
    ownerEmail: string;
    ownerName: string;
    connected: boolean;
  };
  const groupedByUrn = new Map<
    string,
    {
      representative: (typeof rawAccounts)[number];
      connected: boolean;
      actionCount: number;
      owners: AccountOwnerInfo[];
    }
  >();
  for (const acc of rawAccounts) {
    const isConnected = Boolean(acc.access);
    const ownerInfo: AccountOwnerInfo = {
      accountId: acc.id,
      ownerId: acc.ownerId,
      ownerEmail: acc.owner.email ?? "",
      ownerName: [acc.owner.firstName, acc.owner.lastName].filter(Boolean).join(" "),
      connected: isConnected,
    };
    const entry = groupedByUrn.get(acc.urn);
    if (!entry) {
      groupedByUrn.set(acc.urn, {
        representative: acc,
        connected: isConnected,
        actionCount: acc._count.actions,
        owners: [ownerInfo],
      });
      continue;
    }
    entry.owners.push(ownerInfo);
    entry.actionCount += acc._count.actions;
    if (isConnected) entry.connected = true;
    const repConnected = Boolean(entry.representative.access);
    if ((!repConnected && isConnected) || (repConnected === isConnected && acc.updatedAt > entry.representative.updatedAt)) {
      entry.representative = acc;
    }
  }
  const uniqueAccounts = [...groupedByUrn.values()];

  const activeAccounts = uniqueAccounts.filter((entry) => entry.connected).length;

  return Response.json({
    stats: {
      totalUsers: users.length,
      verifiedUsers: users.filter((u) => Boolean(u.email && u.emailVerified)).length,
      adminUsers: users.filter((u) => u.isAdmin).length,
      suspendedUsers: users.filter((u) => u.suspended).length,
      totalAccounts: uniqueAccounts.length,
      activeAccounts,
      disconnectedAccounts: uniqueAccounts.length - activeAccounts,
      totalFollowers: uniqueAccounts.filter((a) => a.connected).reduce((sum, a) => sum + a.representative.followers, 0),
      statusCounts,
      rateLimits: {
        generalUsed: generalActive ? generalWin!.used : 0,
        generalLimit: 85,
        generalResetsAt: generalActive ? generalWin!.resetsAt.toISOString() : null,
        pausedUntil: pauseActive ? pauseWin!.resetsAt.toISOString() : null,
        reposts24h,
        repostLimit24h: 450,
        likes24h,
        likeLimit24h: 450,
      },
    },
    users: users.map((user) => ({
      id: user.id,
      email: user.email ?? "",
      emailVerified: Boolean(user.email && user.emailVerified),
      pendingCode: !user.emailVerified ? user.verificationCode : null,
      hasPassword: Boolean(user.passwordHash),
      firstName: user.firstName ?? "",
      lastName: user.lastName ?? "",
      country: user.country ?? "",
      marketingEmails: user.marketingEmails,
      isAdmin: user.isAdmin,
      suspended: user.suspended,
      accountCount: user._count.accounts,
    })),
    accounts: uniqueAccounts.map(({ representative: account, connected, actionCount, owners }) => ({
      id: account.id,
      ownerId: account.ownerId,
      ownerEmail: account.owner.email ?? "",
      ownerName: [account.owner.firstName, account.owner.lastName].filter(Boolean).join(" "),
      urn: account.urn,
      name: account.name,
      followers: account.followers,
      avatar: account.avatar,
      connected,
      expiresAt: account.expiresAt.toISOString(),
      updatedAt: account.updatedAt.toISOString(),
      actionCount,
      owners,
    })),
    actions: actions.map((action) => ({
      id: action.id,
      accountId: action.accountId,
      accountName: action.account.name,
      ownerId: action.account.ownerId,
      ownerEmail: action.account.owner.email ?? "",
      track: action.track,
      url: action.url,
      kind: action.kind,
      status: action.status,
      at: action.at.toISOString(),
      dueAt: action.dueAt.toISOString(),
      executedAt: action.executedAt ? action.executedAt.toISOString() : null,
      error: action.error,
      comment: action.comment,
    })),
    envConfig: {
      APP_MODE: process.env.APP_MODE ?? "live",
      AUTH_URL: process.env.AUTH_URL ?? "https://app.grooveentertainments.com",
      AUTH_SECRET: process.env.AUTH_SECRET ?? "",
      DATABASE_URL: process.env.DATABASE_URL ?? "",
      TOKEN_ENCRYPTION_KEY: process.env.TOKEN_ENCRYPTION_KEY ?? "",
      SOUNDCLOUD_CLIENT_ID: process.env.SOUNDCLOUD_CLIENT_ID ?? "",
      SOUNDCLOUD_CLIENT_SECRET: process.env.SOUNDCLOUD_CLIENT_SECRET ?? "",
      SOUNDCLOUD_REDIRECT_URI: process.env.SOUNDCLOUD_REDIRECT_URI ?? "https://app.grooveentertainments.com/auth/soundcloud/callback",
      SOUNDCLOUD_WRITES: process.env.SOUNDCLOUD_WRITES ?? "enabled",
    },
  });
}

export async function POST(request: Request) {
  const gate = await requireSuperAdmin();
  if ("error" in gate) return gate.error;
  const { caller } = gate;

  if (request.headers.get("origin") !== new URL(setting("AUTH_URL")).origin) {
    return fail("Origin rejected.", 403);
  }
  const parsed = adminInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail("Check the submitted values.");
  const payload = parsed.data;

  try {
    switch (payload.op) {
      case "create-user": {
        const email = payload.email.trim().toLowerCase();
        const existing = await db.user.findUnique({ where: { email }, select: { id: true } });
        if (existing) return fail("A user with this email already exists.", 409);
        const id = `user:${randomBytes(12).toString("base64url")}`;
        await db.user.create({
          data: {
            id,
            email,
            passwordHash: hashPassword(payload.password),
            firstName: payload.firstName || null,
            lastName: payload.lastName || null,
            country: payload.country || "Sri Lanka",
            emailVerified: true,
            isAdmin: Boolean(payload.isAdmin),
          },
        });
        return Response.json({ ok: true, id, message: `Created user ${email}.` });
      }

      case "toggle-verify": {
        const target = await db.user.findUnique({
          where: { id: payload.userId },
          select: { id: true, email: true, emailVerified: true },
        });
        if (!target) return fail("User not found.", 404);
        if (!target.email) return fail("Add an email address for this user before verifying.");
        const nextVerified = !target.emailVerified;
        await db.user.update({
          where: { id: target.id },
          data: {
            emailVerified: nextVerified,
            verificationCode: null,
            verificationExpiresAt: null,
          },
        });
        return Response.json({ ok: true, message: nextVerified ? `Verified ${target.email}.` : `Marked ${target.email} unverified.` });
      }

      case "toggle-admin": {
        if (payload.userId === caller.id) return fail("You cannot remove your own Super Admin role.");
        const target = await db.user.findUnique({
          where: { id: payload.userId },
          select: { id: true, email: true, isAdmin: true },
        });
        if (!target) return fail("User not found.", 404);
        const nextAdmin = !target.isAdmin;
        await db.user.update({ where: { id: target.id }, data: { isAdmin: nextAdmin } });
        return Response.json({
          ok: true,
          message: nextAdmin ? `Promoted ${target.email || target.id} to Super Admin.` : `Removed Super Admin role from ${target.email || target.id}.`,
        });
      }

      case "toggle-suspend": {
        if (payload.userId === caller.id) return fail("You cannot suspend your own account.");
        const target = await db.user.findUnique({
          where: { id: payload.userId },
          select: { id: true, email: true, suspended: true },
        });
        if (!target) return fail("User not found.", 404);
        const nextSuspended = !target.suspended;
        await db.$transaction(async (tx) => {
          await tx.user.update({ where: { id: target.id }, data: { suspended: nextSuspended } });
          if (nextSuspended) {
            await tx.scheduledAction.updateMany({
              where: { account: { ownerId: target.id }, status: "Planned" },
              data: { status: "Cancelled", error: "User suspended by Super Admin." },
            });
          }
        });
        return Response.json({
          ok: true,
          message: nextSuspended ? `Suspended ${target.email || target.id} and cancelled planned actions.` : `Unsuspended ${target.email || target.id}.`,
        });
      }

      case "reset-password": {
        const target = await db.user.findUnique({
          where: { id: payload.userId },
          select: { id: true, email: true },
        });
        if (!target) return fail("User not found.", 404);
        await db.user.update({
          where: { id: target.id },
          data: { passwordHash: hashPassword(payload.password) },
        });
        return Response.json({ ok: true, message: `Updated password for ${target.email || target.id}.` });
      }

      case "delete-user": {
        if (payload.userId === caller.id) return fail("You cannot delete your own account.");
        const target = await db.user.findUnique({
          where: { id: payload.userId },
          select: { id: true, email: true },
        });
        if (!target) return fail("User not found.", 404);
        await db.$transaction(async (tx) => {
          await tx.scheduledAction.updateMany({
            where: { account: { ownerId: target.id }, parentId: { not: null } },
            data: { parentId: null },
          });
          await tx.scheduledAction.deleteMany({ where: { account: { ownerId: target.id } } });
          await tx.connectedSoundCloudAccount.deleteMany({ where: { ownerId: target.id } });
          await tx.autoTemplate.deleteMany({ where: { ownerId: target.id } });
          await tx.user.delete({ where: { id: target.id } });
        });
        return Response.json({ ok: true, message: `Deleted user ${target.email || target.id}.` });
      }

      case "sync-account": {
        const account = await db.connectedSoundCloudAccount.findUnique({
          where: { id: payload.accountId },
          select: { id: true, name: true, access: true },
        });
        if (!account || !account.access) return fail("Account is disconnected or unavailable.", 404);
        await syncAccount(account.id);
        return Response.json({ ok: true, message: `Synced SoundCloud account ${account.name}.` });
      }

      case "sync-all-accounts": {
        const rawActive = await db.connectedSoundCloudAccount.findMany({
          where: { access: { not: null } },
          select: { id: true, urn: true },
          orderBy: { updatedAt: "desc" },
        });
        if (!rawActive.length) return fail("No active SoundCloud accounts to sync.", 404);
        const byUrn = new Map<string, (typeof rawActive)[number]>();
        for (const item of rawActive) {
          if (!byUrn.has(item.urn)) byUrn.set(item.urn, item);
        }
        const uniqueActive = [...byUrn.values()];
        const results = await Promise.allSettled(uniqueActive.map(({ id }) => syncAccount(id)));
        const synced = results.filter((result) => result.status === "fulfilled").length;
        const failedCount = results.length - synced;
        if (!synced) {
          const rejected = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
          throw rejected?.reason ?? new Error("Could not sync accounts");
        }
        return Response.json({
          ok: true,
          message: `Synced ${synced} of ${uniqueActive.length} unique accounts${failedCount ? ` (${failedCount} failed)` : ""}.`,
        });
      }

      case "transfer-account": {
        const [account, targetUser] = await Promise.all([
          db.connectedSoundCloudAccount.findUnique({
            where: { id: payload.accountId },
            select: { id: true, name: true, urn: true, ownerId: true, access: true, refresh: true, expiresAt: true, followers: true, avatar: true },
          }),
          db.user.findUnique({ where: { id: payload.targetOwnerId }, select: { id: true, email: true } }),
        ]);
        if (!account) return fail("SoundCloud account not found.", 404);
        if (!targetUser) return fail("Target user not found.", 404);
        if (account.ownerId === targetUser.id) return fail("Account already belongs to that user.");
        const duplicate = await db.connectedSoundCloudAccount.findUnique({
          where: { ownerId_urn: { ownerId: targetUser.id, urn: account.urn } },
          select: { id: true, access: true, expiresAt: true },
        });
        if (duplicate) {
          await db.$transaction(async (tx) => {
            if (account.access && (!duplicate.access || account.expiresAt > duplicate.expiresAt)) {
              await tx.connectedSoundCloudAccount.update({
                where: { id: duplicate.id },
                data: {
                  access: account.access,
                  refresh: account.refresh,
                  expiresAt: account.expiresAt,
                  name: account.name,
                  followers: account.followers,
                  avatar: account.avatar,
                },
              });
            }
            await mergeSoundCloudAccountInto(tx, duplicate.id, account.id);
          });
        } else {
          await db.connectedSoundCloudAccount.update({
            where: { id: account.id },
            data: { ownerId: targetUser.id },
          });
        }
        return Response.json({ ok: true, message: `Transferred ${account.name} to ${targetUser.email || targetUser.id}.` });
      }

      case "disconnect-account": {
        const account = await db.connectedSoundCloudAccount.findUnique({
          where: { id: payload.accountId },
          select: { id: true, urn: true, name: true },
        });
        if (!account) return fail("Account is already disconnected or missing.", 404);
        const siblingRows = await db.connectedSoundCloudAccount.findMany({
          where: { urn: account.urn, access: { not: null } },
          select: { id: true },
          orderBy: { updatedAt: "desc" },
        });
        if (!siblingRows.length) return fail("Account is already disconnected or missing.", 404);
        for (const row of siblingRows) {
          const token = await accessFor(row.id).catch(() => null);
          if (token) {
            await soundCloud(token, "/disconnect", "POST").catch((error) => {
              if (!(error instanceof SoundCloudError && error.status === 401)) throw error;
            });
            break;
          }
        }
        await db.$transaction([
          db.connectedSoundCloudAccount.updateMany({ where: { urn: account.urn }, data: { access: null, refresh: null } }),
          db.scheduledAction.updateMany({
            where: { account: { urn: account.urn }, status: "Planned" },
            data: { status: "Cancelled", error: "Disconnected by Super Admin." },
          }),
        ]);
        return Response.json({ ok: true, message: `Disconnected ${account.name} and cancelled planned actions.` });
      }

      case "delete-account": {
        const account = await db.connectedSoundCloudAccount.findUnique({
          where: { id: payload.accountId },
          select: { id: true, urn: true, name: true },
        });
        if (!account) return fail("Account not found.", 404);
        await db.$transaction(async (tx) => {
          await tx.scheduledAction.updateMany({
            where: { account: { urn: account.urn }, parentId: { not: null } },
            data: { parentId: null },
          });
          await tx.scheduledAction.deleteMany({ where: { account: { urn: account.urn } } });
          await tx.connectedSoundCloudAccount.deleteMany({ where: { urn: account.urn } });
        });
        return Response.json({ ok: true, message: `Deleted account ${account.name} and its history.` });
      }

      case "run-action": {
        const action = await db.scheduledAction.findUnique({
          where: { id: payload.actionId },
          include: { account: { select: { access: true, name: true } } },
        });
        if (!action) return fail("Action not found.", 404);
        if (!action.account.access) return fail(`SoundCloud account ${action.account.name} is disconnected.`);

        const now = new Date();
        const needsAtReset = action.kind !== "Unrepost" && now.getTime() - action.at.getTime() > 23 * hour;
        await db.scheduledAction.update({
          where: { id: action.id },
          data: {
            status: "Planned",
            dueAt: now,
            startedAt: null,
            error: null,
            ...(needsAtReset ? { at: now } : {}),
          },
        });

        try {
          await executeAction(action.id);
        } catch (error) {
          if (!(error instanceof TerminalActionError)) throw error;
        }
        const updated = await db.scheduledAction.findUnique({
          where: { id: action.id },
          select: { status: true, error: true },
        });
        return Response.json({
          ok: true,
          message: updated ? `Action ${updated.status.toLowerCase()}${updated.error ? `: ${updated.error}` : "."}` : "Action executed.",
        });
      }

      case "cancel-action": {
        const action = await db.scheduledAction.findUnique({ where: { id: payload.actionId }, select: { id: true } });
        if (!action) return fail("Action not found.", 404);
        await db.$transaction(async (tx) => {
          await tx.scheduledAction.updateMany({
            where: { id: action.id, status: { in: ["Planned", "Running"] } },
            data: { status: "Cancelled", startedAt: null, error: "Cancelled by Super Admin." },
          });
          await tx.scheduledAction.updateMany({
            where: { parentId: action.id, status: { in: ["Planned", "Running"] } },
            data: { status: "Cancelled", startedAt: null, error: "Cancelled by Super Admin." },
          });
        });
        return Response.json({ ok: true, message: "Action cancelled." });
      }

      case "delete-action": {
        const action = await db.scheduledAction.findUnique({ where: { id: payload.actionId }, select: { id: true } });
        if (!action) return fail("Action not found.", 404);
        await db.$transaction(async (tx) => {
          await tx.scheduledAction.deleteMany({ where: { parentId: action.id } });
          await tx.scheduledAction.delete({ where: { id: action.id } });
        });
        return Response.json({ ok: true, message: "Action deleted." });
      }

      case "retry-failed": {
        const failedActions = await db.scheduledAction.findMany({
          where: { status: "Failed", account: { access: { not: null } } },
          select: { id: true, accountId: true, kind: true, at: true },
        });
        if (!failedActions.length) return fail("No failed actions on active accounts to retry.", 404);
        const now = new Date();
        await db.$transaction(
          failedActions.map((item, index) => {
            const needsAtReset = item.kind !== "Unrepost" && now.getTime() - item.at.getTime() > 23 * hour;
            return db.scheduledAction.update({
              where: { id: item.id },
              data: {
                status: "Planned",
                dueAt: now,
                startedAt: null,
                error: null,
                ...(needsAtReset ? { at: new Date(now.getTime() + index) } : {}),
              },
            });
          }),
        );
        const byAccount = new Map<string, string[]>();
        for (const item of failedActions) {
          const list = byAccount.get(item.accountId);
          if (list) list.push(item.id);
          else byAccount.set(item.accountId, [item.id]);
        }
        if (process.env.VERCEL_ENV === "production" || process.env.WORKFLOW_SCHEDULER === "enabled") {
          await Promise.allSettled(
            [...byAccount.values()].map((ids) => startWorkflow(runScheduledActions, [ids, Date.now()])),
          );
        } else {
          await Promise.allSettled([...byAccount.values()].map((ids) => executeActionBatch(ids)));
        }
        return Response.json({ ok: true, message: `Re-queued ${failedActions.length} failed ${failedActions.length === 1 ? "action" : "actions"}.` });
      }

      case "cancel-all-planned": {
        const result = await db.scheduledAction.updateMany({
          where: { status: { in: ["Planned", "Running"] } },
          data: { status: "Cancelled", startedAt: null, error: "Bulk cancelled by Super Admin." },
        });
        return Response.json({ ok: true, message: `Cancelled ${result.count} pending ${result.count === 1 ? "action" : "actions"}.` });
      }

      case "prune-actions": {
        const deleted = await db.$transaction(async (tx) => {
          await tx.scheduledAction.updateMany({
            where: { parent: { status: { in: ["Completed", "Cancelled", "Failed", "Skipped"] } } },
            data: { parentId: null },
          });
          return tx.scheduledAction.deleteMany({
            where: { status: { in: ["Completed", "Cancelled", "Failed", "Skipped"] } },
          });
        });
        return Response.json({ ok: true, message: `Pruned ${deleted.count} finished ${deleted.count === 1 ? "action" : "actions"}.` });
      }

      case "clear-ratelimit": {
        await db.apiWindow.deleteMany({
          where: { key: { in: ["soundcloud-pause", "soundcloud-general"] } },
        });
        return Response.json({ ok: true, message: "Cleared active SoundCloud rate-limit windows." });
      }
    }
  } catch (error) {
    return error instanceof SoundCloudError
      ? fail(error.message, error.status === 429 ? 429 : 502)
      : fail("Could not complete the admin action.", 500);
  }
}
