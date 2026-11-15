import { z } from "zod";
import { auth } from "../../../auth";
import { db } from "../../../lib/db";
import { accessFor, profileSchema, resolveTrack, soundCloud, SoundCloudError } from "../../../lib/soundcloud";
import { parseTrack, planSchedule } from "../../../components/scheduler";

const templateSettings = z.object({ accountGap: z.number().int().min(0).max(10080), trackGap: z.number().int().min(0).max(10080), removeAfter: z.literal([0, 12, 24, 48, 168]) });
const trackUrn = z.string().regex(/^soundcloud:tracks:\d+$/);
const userInput = z.discriminatedUnion("op", [
  z.object({ op: z.literal("import"), urls: z.array(z.string().max(500)).min(1).max(15) }),
  z.object({ op: z.literal("schedule"), tracks: z.array(z.object({ url: z.string().max(500), title: z.string().min(1).max(500), urn: trackUrn })).min(1).max(15), accounts: z.array(z.string()).min(1).max(25), timing: templateSettings.extend({ start: z.string().max(20) }) }),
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
  return Response.json({ accounts, actions: actions.map((action) => ({ id: action.id, track: action.track, account: action.account.name, url: action.url, kind: action.kind, at: action.at, status: action.status, error: action.error, executedAt: action.executedAt })), templates });
}

export async function POST(request: Request) {
  const ownerId = (await auth())?.ownerId;
  if (!ownerId) return fail("Sign in first.", 401);
  if (request.headers.get("origin") !== new URL(request.url).origin) return fail("Origin rejected.", 403);
  const input = userInput.safeParse(await request.json().catch(() => null));
  if (!input.success) return fail("Check the submitted values.");
  const payload = input.data;

  try {
    switch (payload.op) {
      case "import": {
        const parsed = payload.urls.map(parseTrack);
        if (parsed.some((track) => track === null)) return fail("Enter valid public SoundCloud track links.");
        const account = await db.connectedSoundCloudAccount.findFirst({ where: { ownerId, access: { not: null } } });
        if (!account) return fail("Connect a SoundCloud account before importing tracks.");
        const token = await accessFor(account.id);
        const tracks = [];
        for (const track of parsed) if (track) tracks.push(await resolveTrack(token, track.url));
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
        const plan = planSchedule(tracks, accounts.map(({ id, name, followers }) => ({ id, name, followers, initials: "", color: "" })), payload.timing);
        if (!plan.length || new Date(plan[0].at) <= new Date()) return fail("Choose a future start time.");
        const batch = plan.filter((action) => action.kind === "Repost").map((action) => {
          const [trackIndex, accountIndex] = action.id.split("-").map(Number);
          const track = tracks[trackIndex];
          return { accountId: accounts[accountIndex].id, trackUrn: track.urn, track: track.title, url: track.url, kind: "Repost" as const, at: action.at, dueAt: action.at, removeAfter: payload.timing.removeAfter };
        });
        const count = await db.$transaction(async (tx) => {
          const created = await tx.scheduledAction.createManyAndReturn({ data: batch, skipDuplicates: true });
          if (payload.timing.removeAfter) await tx.scheduledAction.createMany({ skipDuplicates: true, data: created.map((repost) => {
            const at = new Date(repost.at.getTime() + payload.timing.removeAfter * 3600000);
            return { parentId: repost.id, accountId: repost.accountId, trackUrn: repost.trackUrn, track: repost.track, url: repost.url, kind: "Unrepost", at, dueAt: at };
          }) });
          return created.length;
        });
        return Response.json({ count });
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
    return error instanceof SoundCloudError ? fail(error.message, error.status === 429 ? 429 : 502) : fail("Could not complete the request. Check your settings or reconnect the account.", 500);
  }
}
