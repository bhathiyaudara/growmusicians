import { z } from "zod";
import { auth } from "../../../auth";
import { db } from "../../../lib/db";
import { executeAction, postponeAction, TerminalActionError } from "../../../lib/scheduled-action";
import { accessFor, profileSchema, resolveTrack, searchTracks, setting, soundCloud, SoundCloudError } from "../../../lib/soundcloud";
import { applyRepostHistory, isTimeZone, normalizeTrackLink, parseTrack, planSchedule, resolveScheduleStart } from "../../../components/scheduler";

export const maxDuration = 60;

const templateSettings = z.object({ accountGap: z.number().int().min(0).max(10080), trackGap: z.number().int().min(0).max(10080), removeAfter: z.literal([0, 12, 24, 48, 168]) });
const engagement = z.object({
  repost: z.boolean(), like: z.boolean(), follow: z.boolean(), comment: z.boolean(),
  removeDuplicates: z.boolean(), sharedComment: z.string().trim().max(1000),
  accountComments: z.record(z.string(), z.string().trim().max(1000)),
});
const artistUrn = z.string().regex(/^soundcloud:users:\d+$/);
const trackUrn = z.string().regex(/^soundcloud:tracks:\d+$/);
const userInput = z.discriminatedUnion("op", [
  z.object({ op: z.literal("search-tracks"), query: z.string().trim().min(3).max(160) }),
  z.object({ op: z.literal("import"), urls: z.array(z.string().max(500)).min(1).max(15) }),
  z.object({ op: z.literal("schedule"), tracks: z.array(z.object({ url: z.string().max(500), title: z.string().min(1).max(500), urn: trackUrn, artist: z.string().max(200).optional(), artistUrn: artistUrn.optional() })).min(1).max(15), accounts: z.array(z.string()).min(1).max(25), timing: templateSettings.extend({ start: z.string().max(20), timeZone: z.string().max(100).refine(isTimeZone).optional(), startOffset: z.number().int().min(-840).max(840).optional(), engagement: engagement.optional() }) }),
  z.object({ op: z.literal("run-action"), id: z.string().min(1).max(100) }),
  z.object({ op: z.literal("cancel"), id: z.string() }),
  z.object({ op: z.literal("refresh"), id: z.string() }),
  z.object({ op: z.literal("disconnect"), id: z.string() }),
  z.object({ op: z.literal("save-template"), name: z.string().trim().min(1).max(60), timing: templateSettings }),
  z.object({ op: z.literal("delete-template"), name: z.string().max(60) }),
]);
const fail = (error: string, status = 400) => Response.json({ error }, { status });

export async function GET() {
  const ownerId = (await auth())?.ownerId;
  if (!ownerId) return fail("Sign in first.", 401);
  const [accounts, actions, templates] = await Promise.all([
    db.connectedSoundCloudAccount.findMany({ where: { ownerId, access: { not: null } }, select: { id: true, name: true, followers: true, avatar: true, updatedAt: true }, orderBy: { name: "asc" } }),
    db.scheduledAction.findMany({ where: { account: { ownerId } }, include: { account: { select: { name: true } } }, orderBy: { at: "asc" } }),
    db.autoTemplate.findMany({ where: { ownerId }, select: { name: true, accountGap: true, trackGap: true, removeAfter: true }, orderBy: { name: "asc" } }),
  ]);
  return Response.json({ accounts, actions: actions.map((action) => ({ id: action.id, track: action.track, account: action.account.name, url: action.url, kind: action.kind, at: action.at, status: action.status, error: action.error, executedAt: action.executedAt, dueAt: action.dueAt, accountId: action.accountId, trackUrn: action.trackUrn, comment: action.comment })), templates });
}

export async function POST(request: Request) {
  const ownerId = (await auth())?.ownerId;
  if (!ownerId) return fail("Sign in first.", 401);
  if (request.headers.get("origin") !== new URL(setting("AUTH_URL")).origin) return fail("Origin rejected.", 403);
  const input = userInput.safeParse(await request.json().catch(() => null));
  if (!input.success) return fail("Check the submitted values.");
  const payload = input.data;

  try {
    switch (payload.op) {
      case "import":
      case "search-tracks": {
        const parsed = payload.op === "import" ? payload.urls.map(normalizeTrackLink) : [];
        if (parsed.some((url) => url === null)) return fail("Enter valid public SoundCloud track links.");
        const account = await db.connectedSoundCloudAccount.findFirst({
          where: { ownerId, access: { not: null } }, select: { id: true }, orderBy: { updatedAt: "desc" },
        });
        if (!account) return fail("Connect a SoundCloud account before looking up tracks.");
        const token = await accessFor(account.id);
        if (payload.op === "search-tracks") return Response.json({ tracks: await searchTracks(token, payload.query) });
        const tracks = [];
        for (const url of new Set(parsed)) if (url) tracks.push(await resolveTrack(token, url));
        return Response.json({ tracks });
      }
      case "schedule": {
        const ids = [...new Set(payload.accounts)];
        const found = await db.connectedSoundCloudAccount.findMany({ where: { ownerId, id: { in: ids }, access: { not: null } } });
        const byId = new Map(found.map((account) => [account.id, account]));
        const accounts = ids.flatMap((id) => byId.get(id) ?? []);
        if (accounts.length !== ids.length) return fail("One or more accounts are unavailable.");
        const tracks = [...new Map(payload.tracks.map((track) => [track.urn, track])).values()];
        if (tracks.some((track) => !parseTrack(track.url))) return fail("Import valid tracks first.");
        const options = payload.timing.engagement;
        if (options?.comment && accounts.some(({ id }) => !options.accountComments[id] && !options.sharedComment)) return fail("Enter a comment for each selected account or supply a shared comment.");
        if (options?.follow && tracks.some((track) => !track.artistUrn)) return fail("Re-import tracks whose uploader could not be identified before scheduling follows.");
        const start = resolveScheduleStart(payload.timing);
        if (!start) return fail("Choose a valid start time in the selected time zone.");
        if (start.toMillis() <= Date.now()) return fail("Choose a future start time.");
        const plan = planSchedule(tracks, accounts.map(({ id, name, followers }) => ({ id, name, followers, initials: "", color: "" })), payload.timing);
        if (!plan.length) return fail("Select at least one action and a valid start time.");
        const removeDuplicates = Boolean(options?.removeDuplicates);
        const result = await db.$transaction(async (tx) => {
          const history = removeDuplicates && options?.repost ? await tx.scheduledAction.findMany({
            where: { accountId: { in: ids }, trackUrn: { in: tracks.map(({ urn }) => urn) }, kind: "Repost", status: "Completed" },
            select: { accountId: true, trackUrn: true },
            distinct: ["accountId", "trackUrn"],
          }) : [];
          const batch = applyRepostHistory(plan, history).filter(({ kind }) => kind !== "Unrepost").map((action) => ({
            accountId: action.accountId!, trackUrn: action.trackUrn!, track: action.track, url: action.url,
            kind: action.kind, at: action.at, dueAt: action.at, status: action.status, error: action.error,
            targetUrn: action.targetUrn, comment: action.comment,
            removeDuplicates: action.kind === "Repost" && removeDuplicates,
            removeAfter: action.kind === "Repost" ? payload.timing.removeAfter : null,
          }));
          const created = await tx.scheduledAction.createManyAndReturn({ data: batch, skipDuplicates: true });
          const removals = created.filter(({ kind, status, removeAfter }) => kind === "Repost" && status === "Planned" && removeAfter).map((repost) => {
            const at = new Date(repost.at.getTime() + payload.timing.removeAfter * 3600000);
            return { parentId: repost.id, accountId: repost.accountId, trackUrn: repost.trackUrn, track: repost.track, url: repost.url, kind: "Unrepost" as const, at, dueAt: at };
          });
          const children = removals.length ? await tx.scheduledAction.createMany({ data: removals, skipDuplicates: true }) : { count: 0 };
          const skipped = created.filter(({ status }) => status === "Skipped").length;
          return { count: created.length - skipped + children.count, skipped };
        });
        return Response.json(result);
      }
      case "run-action": {
        const where = { id: payload.id, account: { ownerId } };
        const action = await db.scheduledAction.findFirst({ where, select: { status: true, dueAt: true } });
        if (!action) return fail("Action not found.", 404);
        if (action.status !== "Planned" || action.dueAt.getTime() > Date.now()) return fail("Only due, planned actions can run now.", 409);
        try {
          await executeAction(payload.id, ownerId);
        } catch (error) {
          if (error instanceof SoundCloudError && error.status === 429) {
            const retryAt = new Date(Math.max(Date.now() + 60_000, error.retryAt?.getTime() ?? 0));
            await postponeAction(payload.id, retryAt, "SoundCloud is rate limiting requests. Try again after the retry time.");
          } else {
            const detail = error instanceof SoundCloudError || error instanceof TerminalActionError
              ? error.message
              : "The action could not be verified. Check SoundCloud before retrying.";
            await db.scheduledAction.updateMany({ where: { ...where, status: "Planned" }, data: { status: "Failed", error: detail } });
          }
        }
        const result = await db.scheduledAction.findFirstOrThrow({ where, select: { status: true, error: true, dueAt: true } });
        return Response.json(result);
      }
      case "cancel": {
        await db.$transaction(async (tx) => {
          const changed = await tx.scheduledAction.updateMany({ where: { id: payload.id, account: { ownerId }, status: "Planned" }, data: { status: "Cancelled" } });
          if (changed.count) await tx.scheduledAction.updateMany({ where: { parentId: payload.id, status: "Planned" }, data: { status: "Cancelled" } });
        });
        return Response.json({ ok: true });
      }
      case "refresh":
      case "disconnect": {
        const account = await db.connectedSoundCloudAccount.findFirst({ where: { id: payload.id, ownerId, access: { not: null } } });
        if (!account) return fail("Account is unavailable.", 404);
        const token = await accessFor(account.id);
        if (payload.op === "refresh") {
          const profile = profileSchema.parse(await (await soundCloud(token, "/me")).json());
          await db.connectedSoundCloudAccount.update({ where: { id: account.id }, data: { name: profile.username, followers: profile.followers_count ?? 0, avatar: profile.avatar_url } });
        } else {
          await soundCloud(token, "/disconnect", "POST").catch((error) => {
            if (!(error instanceof SoundCloudError && error.status === 401)) throw error;
          });
          await db.$transaction([
            db.connectedSoundCloudAccount.update({ where: { id: account.id }, data: { access: null, refresh: null } }),
            db.scheduledAction.updateMany({ where: { accountId: account.id, status: "Planned" }, data: { status: "Cancelled", error: "Account disconnected." } }),
          ]);
        }
        return Response.json({ ok: true });
      }
      case "save-template": {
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
    }
  } catch (error) {
    if (error instanceof SoundCloudError && (payload.op === "import" || payload.op === "search-tracks")) {
      if (error.status === 404) return fail("SoundCloud could not find a public track for that link.", 404);
      if (error.status === 401) return fail("Reconnect your SoundCloud account and try again.", 401);
      if (error.status === 429) return fail("SoundCloud is rate limiting requests. Try again shortly.", 429);
    }
    return error instanceof SoundCloudError ? fail(error.message, error.status === 429 ? 429 : 502) : fail("Could not complete the request. Check your settings or reconnect the account.", 500);
  }
}
