import { z } from "zod";
import { auth } from "../../../auth";
import { db, ensureAdminBootstrap, ensureUserSchema } from "../../../lib/db";
import { generateVerificationCode, sendVerificationEmail } from "../../../lib/email";
import { hashPassword } from "../../../lib/password";
import { start as startWorkflow } from "workflow/api";
import { runScheduledActions } from "../../../workflows/scheduled-actions";
import { accessFor, profileSchema, resolveTrack, searchTracks, setting, soundCloud, SoundCloudError } from "../../../lib/soundcloud";
import { applyRepostHistory, getEffectiveTrackSettings, isTimeZone, normalizeTrackLink, parseTrack, planSchedule, resolveScheduleStart } from "../../../components/scheduler";

export const maxDuration = 60;

class ScheduleStartError extends Error {}

const templateSettings = z.object({ accountGap: z.number().int().min(1).max(10080), trackGap: z.number().int().min(1).max(10080), removeAfter: z.literal([0, 12, 24, 48, 168]) });
const actionLimit = z.number().int().min(1).max(5000).nullable().optional();
const optOffset = z.number().int().min(-840).max(840).nullable().optional().transform((v) => v ?? undefined);
const engagement = z.object({
  repost: z.boolean(), like: z.boolean(), follow: z.boolean(), comment: z.boolean(),
  repostLimit: actionLimit, likeLimit: actionLimit, commentLimit: actionLimit, followLimit: actionLimit,
  removeDuplicates: z.boolean(), sharedComment: z.string().trim().max(50000),
  accountComments: z.record(z.string(), z.string().trim().max(1000)),
});
const trackScheduleSettings = z.object({
  start: z.string().max(40).optional(),
  startOffset: optOffset,
  accountGap: z.number().int().min(1).max(10080).optional(),
  removeAfter: z.literal([0, 12, 24, 48, 168]).optional(),
  accounts: z.array(z.string()).max(5000).optional(),
  engagement: engagement.optional(),
});
const artistUrn = z.string().regex(/^soundcloud:users:\d+$/);
const trackUrn = z.string().regex(/^soundcloud:tracks:\d+$/);
const userInput = z.discriminatedUnion("op", [
  z.object({ op: z.literal("search-tracks"), query: z.string().trim().min(3).max(160) }),
  z.object({ op: z.literal("import"), urls: z.array(z.string().max(500)).min(1).max(15) }),
  z.object({
    op: z.literal("schedule"),
    tracks: z.array(
      z.object({
        url: z.string().max(500),
        title: z.string().min(1).max(500),
        urn: trackUrn,
        artist: z.string().max(500).nullable().optional().transform((v) => v ?? undefined),
        artistUrn: artistUrn.nullable().optional().transform((v) => v ?? undefined),
      }),
    ).min(1).max(15),
    accounts: z.array(z.string()).min(1).max(5000),
    timing: templateSettings.extend({
      start: z.string().max(40),
      duration: z.number().int().min(10).max(43200).optional(),
      timeZone: z.string().max(100).refine(isTimeZone).optional(),
      startOffset: optOffset,
      engagement: engagement.optional(),
      trackSettings: z.record(z.string().max(500), trackScheduleSettings).optional(),
    }),
  }),
  z.object({ op: z.literal("cancel"), id: z.string() }),
  z.object({ op: z.literal("retry"), id: z.string() }),
  z.object({ op: z.literal("refresh"), id: z.string() }),
  z.object({ op: z.literal("sync-accounts") }),
  z.object({ op: z.literal("disconnect"), id: z.string() }),
  z.object({ op: z.literal("save-template"), name: z.string().trim().min(1).max(60), timing: templateSettings }),
  z.object({ op: z.literal("delete-template"), name: z.string().max(60) }),
  z.object({
    op: z.literal("save-profile"),
    email: z.email().max(200).optional().or(z.literal("")),
    confirmEmail: z.string().max(200).optional(),
    password: z.string().max(200).optional(),
    confirmPassword: z.string().max(200).optional(),
    firstName: z.string().trim().max(100).optional(),
    lastName: z.string().trim().max(100).optional(),
    address: z.string().trim().max(300).optional(),
    country: z.string().trim().max(100).optional(),
    marketingEmails: z.boolean().optional(),
  }),
  z.object({ op: z.literal("send-verification") }),
  z.object({ op: z.literal("verify-email"), code: z.string().trim().regex(/^\d{6}$/) }),
]);
const fail = (error: string, status = 400) => Response.json({ error }, { status });

async function syncAccount(id: string) {
  const token = await accessFor(id);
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
  const ownerId = (await auth())?.ownerId;
  if (!ownerId) return fail("Sign in first.", 401);
  await ensureUserSchema();
  await ensureAdminBootstrap(ownerId);
  const user = await db.user.findUnique({
    where: { id: ownerId },
    select: { id: true, email: true, emailVerified: true, verificationCode: true, passwordHash: true, firstName: true, lastName: true, address: true, country: true, marketingEmails: true, isAdmin: true, suspended: true },
  });
  if (user?.suspended) return fail("Your account has been suspended.", 403);
  const isAdmin = Boolean(user?.isAdmin);
  const [rawAccountsAll, actions, templates] = await Promise.all([
    db.connectedSoundCloudAccount.findMany({ where: isAdmin ? { access: { not: null } } : { ownerId, access: { not: null } }, select: { id: true, urn: true, ownerId: true, name: true, followers: true, avatar: true, expiresAt: true, updatedAt: true }, orderBy: [{ updatedAt: "desc" }, { name: "asc" }] }),
    db.scheduledAction.findMany({ where: isAdmin ? undefined : { account: { ownerId } }, include: { account: { select: { name: true, urn: true } } }, orderBy: { id: "desc" } }),
    db.autoTemplate.findMany({ where: { ownerId }, select: { name: true, accountGap: true, trackGap: true, removeAfter: true }, orderBy: { name: "asc" } }),
  ]);
  const rawAccountsMap = new Map<string, (typeof rawAccountsAll)[number]>();
  for (const acc of rawAccountsAll) {
    const existing = rawAccountsMap.get(acc.urn);
    if (!existing || (acc.ownerId === ownerId && existing.ownerId !== ownerId)) {
      rawAccountsMap.set(acc.urn, acc);
    }
  }
  const rawAccounts = [...rawAccountsMap.values()].sort((a, b) => a.name.localeCompare(b.name));
  const shownIdByUrn = new Map(rawAccounts.map(({ urn, id }) => [urn, id]));
  const accounts = rawAccounts.map(({ id, name, followers, avatar, updatedAt }) => ({ id, name, followers, avatar, updatedAt }));
  const profile = {
    id: ownerId,
    email: user?.email ?? "",
    emailVerified: Boolean(user?.email && user?.emailVerified),
    pendingVerificationCode: !process.env.RESEND_API_KEY && user?.email && !user?.emailVerified ? (user?.verificationCode ?? undefined) : undefined,
    hasPassword: Boolean(user?.passwordHash),
    isAdmin,
    firstName: user?.firstName ?? "",
    lastName: user?.lastName ?? "",
    address: user?.address ?? "",
    country: user?.country ?? "Sri Lanka",
    marketingEmails: user?.marketingEmails ?? false,
  };
  return Response.json({ accounts, actions: actions.map((action) => ({ id: action.id, track: action.track, account: action.account.name, url: action.url, kind: action.kind, at: action.at, status: action.status, error: action.error, executedAt: action.executedAt, dueAt: action.dueAt, accountId: shownIdByUrn.get(action.account.urn) ?? action.accountId, trackUrn: action.trackUrn, comment: action.comment })), templates, profile });
}

export async function POST(request: Request) {
  const ownerId = (await auth())?.ownerId;
  if (!ownerId) return fail("Sign in first.", 401);
  if (request.headers.get("origin") !== new URL(setting("AUTH_URL")).origin) return fail("Origin rejected.", 403);
  const input = userInput.safeParse(await request.json().catch(() => null));
  if (!input.success) return fail("Check the submitted values.");
  const payload = input.data;

  try {
    await ensureUserSchema();
    await ensureAdminBootstrap(ownerId);
    const actor = await db.user.findUnique({
      where: { id: ownerId },
      select: { email: true, emailVerified: true, isAdmin: true, suspended: true },
    });
    if (actor?.suspended) {
      return fail("Your account has been suspended.", 403);
    }
    const isAdmin = Boolean(actor?.isAdmin);
    if (!["save-profile", "send-verification", "verify-email"].includes(payload.op) && !isAdmin && (!actor?.email || !actor.emailVerified)) {
      return fail("Add and verify your email address before using the platform.", 403);
    }
    switch (payload.op) {
      case "import":
      case "search-tracks": {
        const parsed = payload.op === "import" ? payload.urls.map(normalizeTrackLink) : [];
        if (parsed.some((url) => url === null)) return fail("Enter valid public SoundCloud track links.");
        const candidates = await db.connectedSoundCloudAccount.findMany({
          where: isAdmin ? { access: { not: null } } : { ownerId, access: { not: null } },
          select: { id: true },
          orderBy: [{ expiresAt: "desc" }, { updatedAt: "desc" }],
          take: 5,
        });
        if (!candidates.length) return fail("Connect a SoundCloud account before looking up tracks.");
        let token: string | null = null;
        let lastTokenError: unknown;
        for (const candidate of candidates) {
          try {
            token = await accessFor(candidate.id);
            break;
          } catch (err) {
            lastTokenError = err;
          }
        }
        if (!token) throw lastTokenError ?? new SoundCloudError(401);
        if (payload.op === "search-tracks") return Response.json({ tracks: await searchTracks(token, payload.query) });
        const tracks = [];
        for (const url of new Set(parsed)) if (url) tracks.push(await resolveTrack(token, url));
        return Response.json({ tracks });
      }
      case "schedule": {
        const defaultIds = [...new Set(payload.accounts)];
        const tracks = [...new Map(payload.tracks.map((track) => [track.urn, track])).values()];
        if (tracks.some((track) => !parseTrack(track.url))) return fail("Import valid tracks first.");
        const effectiveTracks = tracks.map((track) => ({
          track,
          eff: getEffectiveTrackSettings(track, payload.timing, defaultIds),
        }));
        const allIds = [...new Set([...defaultIds, ...effectiveTracks.flatMap(({ eff }) => eff.accounts)])];
        const found = await db.connectedSoundCloudAccount.findMany({ where: isAdmin ? { id: { in: allIds }, access: { not: null } } : { ownerId, id: { in: allIds }, access: { not: null } } });
        const byId = new Map(found.map((account) => [account.id, account]));
        if (found.length !== allIds.length) return fail("One or more accounts are unavailable.");

        if (effectiveTracks.some(({ eff }) => !eff.start)) {
          const start = resolveScheduleStart(payload.timing);
          if (!start) return fail("Choose a valid start time in the selected time zone.");
          if (start.toMillis() < Date.now() - 15 * 60_000) return fail("Choose the current time or a future start time.");
        }

        for (const { track, eff } of effectiveTracks) {
          if (!eff.accounts.length) return fail(`Select at least one account for "${track.title}".`);
          if (![eff.engagement.repost, eff.engagement.like, eff.engagement.comment, eff.engagement.follow].some(Boolean)) {
            return fail(`Select at least one action for "${track.title}".`);
          }
          if (eff.engagement.comment) {
            const commentLines = eff.engagement.sharedComment.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
            const maxTrackComments = Math.min(eff.accounts.length, eff.engagement.commentLimit ?? eff.accounts.length);
            if (!commentLines.length) {
              return fail(`Enter at least one comment for "${track.title}".`);
            }
            if (eff.engagement.commentLimit && commentLines.length !== maxTrackComments) {
              return fail(`Enter ${maxTrackComments} ${maxTrackComments === 1 ? "comment" : "comments"} (one per line) for "${track.title}".`);
            }
            if (commentLines.length > maxTrackComments) {
              return fail(`You can add at most ${maxTrackComments} ${maxTrackComments === 1 ? "comment" : "comments"} for "${track.title}".`);
            }
          }
          if (eff.engagement.follow && !track.artistUrn) {
            return fail(`Re-import "${track.title}" whose uploader could not be identified before scheduling follows.`);
          }
          if (eff.start) {
            const trackStart = resolveScheduleStart({ start: eff.start, timeZone: payload.timing.timeZone, startOffset: eff.startOffset });
            if (!trackStart) return fail(`Choose a valid start time for "${track.title}" in the selected time zone.`);
            if (trackStart.toMillis() < Date.now() - 15 * 60_000) return fail(`Choose the current time or a future start time for "${track.title}".`);
          }
        }

        const toAccountShape = (id: string) => {
          const account = byId.get(id)!;
          return { id: account.id, name: account.name, followers: account.followers, initials: "", color: "" };
        };
        const defaultAccounts = defaultIds.map(toAccountShape);
        const allAccounts = allIds.map(toAccountShape);
        const plan = planSchedule(tracks, defaultAccounts, payload.timing, allAccounts);
        if (!plan.length) return fail("Select at least one action and a valid start time.");
        const checkDuplicates = effectiveTracks.some(({ eff }) => eff.engagement.repost && eff.engagement.removeDuplicates);
        const { planned, skipped } = await db.$transaction(async (tx) => {
          const selectedIdByUrn = new Map(found.map(({ urn, id }) => [urn, id]));
          const past = await tx.scheduledAction.findMany({
            where: { account: { urn: { in: found.map(({ urn }) => urn) } }, trackUrn: { in: tracks.map(({ urn }) => urn) }, kind: { in: ["Repost", "Like"] }, status: "Completed" },
            select: { kind: true, trackUrn: true, account: { select: { urn: true } } },
          });
          const done = (wanted: "Repost" | "Like") => past.filter(({ kind }) => kind === wanted).map(({ trackUrn, account }) => ({ accountId: selectedIdByUrn.get(account.urn), trackUrn }));
          const batch = applyRepostHistory(plan, checkDuplicates ? done("Repost") : [], done("Like")).filter(({ kind }) => kind !== "Unrepost").map((action) => ({
            accountId: action.accountId!, trackUrn: action.trackUrn!, track: action.track, url: action.url,
            kind: action.kind, at: action.at, dueAt: action.at, status: action.status, error: action.error,
            targetUrn: action.targetUrn, comment: action.comment,
            removeDuplicates: action.kind === "Repost" && Boolean(action.removeDuplicates),
            removeAfter: action.kind === "Repost" ? (action.removeAfter ?? payload.timing.removeAfter) : null,
          }));
          const created = await tx.scheduledAction.createManyAndReturn({ data: [...batch].reverse(), skipDuplicates: true });
          const removals = created.filter(({ kind, status, removeAfter }) => kind === "Repost" && status === "Planned" && removeAfter).map((repost) => {
            const at = new Date(repost.at.getTime() + (repost.removeAfter ?? payload.timing.removeAfter) * 3600000);
            return { parentId: repost.id, accountId: repost.accountId, trackUrn: repost.trackUrn, track: repost.track, url: repost.url, kind: "Unrepost" as const, at, dueAt: at };
          });
          const children = removals.length ? await tx.scheduledAction.createManyAndReturn({ data: removals, skipDuplicates: true }) : [];
          const plannedRows = [...created, ...children].filter(({ status }) => status === "Planned");
          const skippedCount = created.filter(({ status }) => status === "Skipped").length;
          return { planned: plannedRows, skipped: skippedCount };
        }, { timeout: 25_000 });

        if (planned.length && (process.env.VERCEL_ENV === "production" || process.env.WORKFLOW_SCHEDULER === "enabled")) {
          const sortedPlanned = [...planned].sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());
          const chunkSize = 100;
          const chunks: (typeof sortedPlanned)[] = [];
          for (let i = 0; i < sortedPlanned.length; i += chunkSize) {
            chunks.push(sortedPlanned.slice(i, i + chunkSize));
          }
          try {
            await Promise.all(
              chunks.map((group) =>
                startWorkflow(runScheduledActions, [
                  group.map(({ id }) => id),
                  Math.min(...group.map(({ dueAt }) => dueAt.getTime())),
                ]),
              ),
            );
          } catch (error) {
            console.error("Could not start scheduled actions workflow", error instanceof Error ? error.name : "Unknown");
            throw new ScheduleStartError();
          }
        }
        return Response.json({ count: planned.length, skipped });
      }
      case "cancel": {
        await db.$transaction(async (tx) => {
          const changed = await tx.scheduledAction.updateMany({ where: isAdmin ? { id: payload.id, status: "Planned" } : { id: payload.id, account: { ownerId }, status: "Planned" }, data: { status: "Cancelled" } });
          if (changed.count) await tx.scheduledAction.updateMany({ where: { parentId: payload.id, status: "Planned" }, data: { status: "Cancelled" } });
        });
        return Response.json({ ok: true });
      }
      case "retry": {
        const now = new Date();
        const rows = await db.$transaction(async (tx) => {
          // Only a failed action can be retried, so a double click queues it once.
          const changed = await tx.scheduledAction.updateMany({
            where: { id: payload.id, status: "Failed", account: isAdmin ? { access: { not: null } } : { ownerId, access: { not: null } } },
            data: { status: "Planned", at: now, dueAt: now, startedAt: null, error: null },
          });
          if (!changed.count) return [];
          const action = await tx.scheduledAction.findUniqueOrThrow({ where: { id: payload.id }, select: { id: true, dueAt: true, removeAfter: true } });
          if (!action.removeAfter) return [action];
          // A retried repost gets its auto-unrepost back.
          const at = new Date(now.getTime() + action.removeAfter * 3600000);
          const children = await tx.scheduledAction.updateManyAndReturn({
            where: { parentId: action.id, status: { in: ["Planned", "Skipped"] } },
            data: { status: "Planned", at, dueAt: at, error: null },
            select: { id: true, dueAt: true },
          });
          return [action, ...children];
        });
        if (!rows.length) return fail("This action cannot be retried. Check that the account is still connected.", 409);
        if (process.env.VERCEL_ENV === "production" || process.env.WORKFLOW_SCHEDULER === "enabled") {
          try {
            await Promise.all(rows.map(({ id, dueAt }) => startWorkflow(runScheduledActions, [[id], dueAt.getTime()])));
          } catch (error) {
            console.error("Could not start scheduled actions workflow", error instanceof Error ? error.name : "Unknown");
            await db.scheduledAction.updateMany({ where: { id: payload.id, status: "Planned" }, data: { status: "Failed", error: "Retry could not be started." } });
            throw new ScheduleStartError();
          }
        }
        return Response.json({ ok: true });
      }
      case "sync-accounts": {
        const accounts = await db.connectedSoundCloudAccount.findMany({ where: isAdmin ? { access: { not: null } } : { ownerId, access: { not: null } }, select: { id: true } });
        if (!accounts.length) return fail("No connected SoundCloud accounts to sync.", 404);
        const results = await Promise.allSettled(accounts.map(({ id }) => syncAccount(id)));
        const synced = results.filter((result) => result.status === "fulfilled").length;
        if (!synced) {
          const rejected = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
          throw rejected?.reason ?? new Error("Could not sync accounts");
        }
        return Response.json({ ok: true, synced });
      }
      case "refresh":
      case "disconnect": {
        const account = await db.connectedSoundCloudAccount.findFirst({ where: isAdmin ? { id: payload.id, access: { not: null } } : { id: payload.id, ownerId, access: { not: null } } });
        if (!account) return fail("Account is unavailable.", 404);
        if (payload.op === "refresh") {
          await syncAccount(account.id);
        } else {
          const otherActive = await db.connectedSoundCloudAccount.count({
            where: { urn: account.urn, id: { not: account.id }, access: { not: null } },
          });
          if (otherActive === 0) {
            const token = await accessFor(account.id).catch(() => null);
            if (token) {
              await soundCloud(token, "/disconnect", "POST").catch((error) => {
                if (!(error instanceof SoundCloudError && error.status === 401)) throw error;
              });
            }
          }
          await db.$transaction([
            db.connectedSoundCloudAccount.update({ where: { id: account.id }, data: { access: null, refresh: null } }),
            db.scheduledAction.updateMany({ where: { accountId: account.id, status: "Planned" }, data: { status: "Cancelled", error: "Account disconnected." } }),
          ]);
        }
        return Response.json({ ok: true });
      }
      case "save-template": {
        await ensureUserSchema();
        await db.$transaction([
          db.user.upsert({ where: { id: ownerId }, create: { id: ownerId }, update: {} }),
          db.autoTemplate.upsert({ where: { ownerId_name: { ownerId, name: payload.name } }, create: { ...payload.timing, ownerId, name: payload.name }, update: payload.timing }),
        ]);
        return Response.json({ ok: true });
      }
      case "delete-template": {
        await db.autoTemplate.deleteMany({ where: { ownerId, name: payload.name } });
        return Response.json({ ok: true });
      }
      case "save-profile": {
        await ensureUserSchema();
        const existingUser = await db.user.findUnique({
          where: { id: ownerId },
          select: { id: true, email: true, emailVerified: true, passwordHash: true },
        });
        const nextEmail = (payload.email !== undefined ? payload.email : existingUser?.email ?? "").trim().toLowerCase();
        if (!nextEmail) return fail("An email address is required.");
        if (nextEmail !== (existingUser?.email ?? "")) {
          if ((payload.confirmEmail?.trim().toLowerCase() ?? "") !== nextEmail) {
            return fail("Email addresses do not match.");
          }
          const conflict = await db.user.findFirst({ where: { email: nextEmail, id: { not: ownerId } }, select: { id: true } });
          if (conflict) return fail("That email address is already linked to another account.", 409);
        }
        const password = payload.password ?? "";
        if (password) {
          if (password.length < 8) return fail("Password must be at least 8 characters.");
          if (password !== (payload.confirmPassword ?? "")) return fail("Passwords do not match.");
        } else if (!existingUser?.passwordHash) {
          return fail("Set a password of at least 8 characters so you can always sign in with your email.");
        }
        const updateData: {
          email?: string | null;
          firstName?: string | null;
          lastName?: string | null;
          address?: string | null;
          country?: string | null;
          marketingEmails?: boolean;
          passwordHash?: string;
          emailVerified?: boolean;
          verificationCode?: string | null;
          verificationExpiresAt?: Date | null;
        } = {};
        if (payload.email !== undefined) updateData.email = nextEmail;
        if (payload.firstName !== undefined) updateData.firstName = payload.firstName || null;
        if (payload.lastName !== undefined) updateData.lastName = payload.lastName || null;
        if (payload.address !== undefined) updateData.address = payload.address || null;
        if (payload.country !== undefined) updateData.country = payload.country || null;
        if (payload.marketingEmails !== undefined) updateData.marketingEmails = payload.marketingEmails;
        if (password) updateData.passwordHash = hashPassword(password);

        const needsVerification = nextEmail !== (existingUser?.email ?? "") || !existingUser?.emailVerified;
        let verificationCode: string | undefined;
        let delivered = false;
        if (needsVerification) {
          const { code, expiresAt } = generateVerificationCode();
          updateData.email = nextEmail;
          updateData.emailVerified = false;
          updateData.verificationCode = code;
          updateData.verificationExpiresAt = expiresAt;
          await db.user.upsert({ where: { id: ownerId }, create: { id: ownerId, ...updateData }, update: updateData });
          const delivery = await sendVerificationEmail({ to: nextEmail, code, origin: new URL(setting("AUTH_URL")).origin });
          delivered = delivery.delivered;
          if (!delivered) verificationCode = code;
        } else {
          await db.user.upsert({ where: { id: ownerId }, create: { id: ownerId, ...updateData }, update: updateData });
        }
        return Response.json({ ok: true, verificationRequired: needsVerification, delivered, verificationCode });
      }
      case "send-verification": {
        await ensureUserSchema();
        const user = await db.user.findUnique({ where: { id: ownerId }, select: { email: true, emailVerified: true } });
        if (!user?.email) return fail("Save an email address first.");
        if (user.emailVerified) return Response.json({ ok: true, alreadyVerified: true });
        const { code, expiresAt } = generateVerificationCode();
        await db.user.update({
          where: { id: ownerId },
          data: { verificationCode: code, verificationExpiresAt: expiresAt },
        });
        const delivery = await sendVerificationEmail({ to: user.email, code, origin: new URL(setting("AUTH_URL")).origin });
        return Response.json({
          ok: true,
          delivered: delivery.delivered,
          verificationCode: delivery.delivered ? undefined : code,
        });
      }
      case "verify-email": {
        await ensureUserSchema();
        const user = await db.user.findUnique({
          where: { id: ownerId },
          select: { email: true, emailVerified: true, verificationCode: true, verificationExpiresAt: true },
        });
        if (!user?.email) return fail("Save an email address first.");
        if (user.emailVerified) return Response.json({ ok: true });
        if (
          !user.verificationCode ||
          user.verificationCode !== payload.code ||
          !user.verificationExpiresAt ||
          user.verificationExpiresAt.getTime() <= Date.now()
        ) {
          return fail("Invalid or expired verification code. Request a new code.");
        }
        await db.user.update({
          where: { id: ownerId },
          data: { emailVerified: true, verificationCode: null, verificationExpiresAt: null },
        });
        return Response.json({ ok: true });
      }
    }
  } catch (error) {
    if (error instanceof ScheduleStartError) return fail("Automatic scheduling is unavailable. Try saving again shortly.", 503);
    if (error instanceof SoundCloudError && (payload.op === "import" || payload.op === "search-tracks")) {
      if (error.status === 404) return fail("SoundCloud could not find a public track for that link.", 404);
      if (error.status === 401) return fail("Reconnect your SoundCloud account and try again.", 401);
      if (error.status === 429) return fail("SoundCloud is rate limiting requests. Try again shortly.", 429);
    }
    return error instanceof SoundCloudError ? fail(error.message, error.status === 429 ? 429 : 502) : fail("Could not complete the request. Check your settings or reconnect the account.", 500);
  }
}
