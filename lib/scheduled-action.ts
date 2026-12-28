import { randomInt } from "node:crypto";
import type { ScheduledAction } from "@prisma/client";
import { db } from "./db";
import { accessFor, soundCloud, SoundCloudError } from "./soundcloud";

const hour = 3600_000;
const day = 24 * hour;

export async function postponeAction(id: string, dueAt: Date, error: string, status: "Planned" | "Running" = "Planned") {
  await db.scheduledAction.updateMany({
    where: { id, status },
    data: { status: "Planned", startedAt: null, dueAt, error },
  });
}

export class TerminalActionError extends Error {}

type PreparedAction = { action: ScheduledAction; token: string };

async function finish(id: string, status: "Skipped" | "Failed", error: string, from: "Planned" | "Running" = "Planned") {
  await db.scheduledAction.updateMany({ where: { id, status: from }, data: { status, error } });
}

async function prepareAction(id: string): Promise<PreparedAction | undefined> {
  const action = await db.scheduledAction.findUnique({
    where: { id }, include: { account: true, parent: true },
  });
  if (!action || action.status !== "Planned" || action.dueAt.getTime() > Date.now()) return;
  if (!action.account.access) throw new TerminalActionError("SoundCloud account disconnected.");

  if (action.kind === "Unrepost" && action.parent?.status !== "Completed") {
    if (action.parent && ["Planned", "Running"].includes(action.parent.status)) {
      await postponeAction(id, new Date(Date.now() + 60_000), "Waiting for the original repost.");
    } else await finish(id, "Skipped", "The scheduler did not create the original repost.");
    return;
  }

  const now = Date.now();
  if (action.kind !== "Unrepost" && now - action.at.getTime() > day) {
    await finish(id, "Skipped", "The planned action is more than 24 hours overdue.");
    return;
  }

  if (action.kind === "Repost" && action.removeDuplicates) {
    const previous = await db.scheduledAction.findFirst({
      where: { accountId: action.accountId, trackUrn: action.trackUrn, kind: "Repost", status: "Completed" },
      select: { id: true },
    });
    if (previous) {
      await finish(id, "Skipped", "This account reposted the track in a previous schedule.");
      return;
    }
  }
  if (action.kind === "Like") {
    const previous = await db.scheduledAction.findFirst({
      where: { accountId: action.accountId, trackUrn: action.trackUrn, kind: "Like", status: "Completed" },
      select: { id: true },
    });
    if (previous) {
      await finish(id, "Skipped", "This account already liked the track in a previous schedule.");
      return;
    }
  }
  if (action.kind === "Follow" && action.targetUrn === action.account.urn) {
    await finish(id, "Skipped", "An account cannot follow itself.");
    return;
  }
  if (action.kind === "Follow" && action.targetUrn) {
    const previous = await db.scheduledAction.findFirst({
      where: { accountId: action.accountId, targetUrn: action.targetUrn, kind: "Follow", status: "Completed" },
      select: { id: true },
    });
    if (previous) {
      await finish(id, "Skipped", "This account already followed this artist in a previous schedule.");
      return;
    }
  }
  if (action.kind === "Comment" && !action.comment) throw new TerminalActionError("Missing comment text.");
  if (action.kind === "Follow" && !action.targetUrn) throw new TerminalActionError("Missing artist account.");

  const token = await accessFor(action.accountId);
  return { action, token };
}

/**
 * Pick a distinct track offset in ms (0:06-1:35) so SoundCloud does not default
 * every comment to 0:00 and nest subsequent accounts under the first comment.
 */
function commentTimestampMs(actionId: string): number {
  let hash = 0;
  for (let i = 0; i < actionId.length; i += 1) {
    hash = (hash * 31 + actionId.charCodeAt(i)) >>> 0;
  }
  const slotMs = (hash % 75) * 1_000;
  const jitterMs = randomInt(0, 15_001);
  return 6_000 + slotMs + jitterMs;
}

async function writeAction({ action, token }: PreparedAction) {
  const { id } = action;
  try {
    const track = encodeURIComponent(action.trackUrn);
    const request = {
      Repost: { path: `/reposts/tracks/${track}`, method: "POST" },
      Unrepost: { path: `/reposts/tracks/${track}`, method: "DELETE" },
      Like: { path: `/likes/tracks/${track}`, method: "POST" },
      Comment: {
        path: `/tracks/${track}/comments`,
        method: "POST",
        body: {
          comment: {
            body: action.comment,
            timestamp: commentTimestampMs(action.id),
          },
        },
      },
      Follow: { path: `/me/followings/${encodeURIComponent(action.targetUrn ?? "")}`, method: "PUT" },
    }[action.kind];
    let current = token;
    const send = (body?: object) => soundCloud(current, request.path, request.method, body).catch(async (error) => {
      if (!(error instanceof SoundCloudError && error.status === 401)) throw error;
      current = await accessFor(action.accountId, true);
      return soundCloud(current, request.path, request.method, body);
    });
    await send(request.body).catch(async (error) => {
      // A 400 means nothing was posted. The usual fixable cause is a position past the end
      // of a short track, so try once more near the start of the song.
      if (!(action.kind === "Comment" && error instanceof SoundCloudError && error.status === 400)) throw error;
      return send({ comment: { body: action.comment, timestamp: randomInt(1_000, 5_001) } });
    });
  } catch (error) {
    if (action.kind === "Unrepost" && error instanceof SoundCloudError && error.status === 404) {
      await finish(id, "Skipped", "The repost is already absent.", "Running");
      return;
    }
    if (error instanceof SoundCloudError && error.status === 429) {
      const resetsAt = new Date(Math.max(Date.now() + 60_000, error.retryAt?.getTime() ?? 0));
      await db.apiWindow.upsert({ where: { key: "soundcloud-pause" }, update: { resetsAt }, create: { key: "soundcloud-pause", used: 0, resetsAt } });
      return postponeAction(id, resetsAt, error.message, "Running");
    }
    const message = error instanceof SoundCloudError && error.status < 500 ? error.message : "SoundCloud write outcome is uncertain. Check the account before rescheduling.";
    await finish(id, "Failed", message, "Running");
    throw new TerminalActionError(message);
  }

  const executedAt = new Date();
  await db.$transaction(async (tx) => {
    await tx.scheduledAction.update({ where: { id }, data: { status: "Completed", executedAt } });
    if (action.kind === "Repost" && action.removeAfter) {
      const dueAt = new Date(executedAt.getTime() + action.removeAfter * hour);
      await tx.scheduledAction.updateMany({ where: { parentId: id, status: "Planned" }, data: { dueAt } });
    }
  });
}

async function reserveBatch(accountId: string, ids: string[]) {
  return db.$transaction(async (tx) => {
    // Serialize capacity reservations across background runners.
    await tx.$queryRaw`SELECT 1::int AS locked FROM pg_advisory_xact_lock(719407231)`;
    const now = Date.now();
    const candidates = await tx.scheduledAction.findMany({
      where: { id: { in: ids }, status: "Planned", dueAt: { lte: new Date(now) }, account: { access: { not: null } } },
      select: { id: true, kind: true },
    });
    const readyIds = candidates.map(({ id }) => id);
    if (!readyIds.length) return { ids: [] };
    const pause = await tx.apiWindow.findUnique({ where: { key: "soundcloud-pause" } });
    if (pause && pause.resetsAt.getTime() > now) {
      return { ids: [], waitIds: readyIds, dueAt: pause.resetsAt, error: "Waiting for SoundCloud’s rate limit to reset." };
    }
    const accountRow = await tx.connectedSoundCloudAccount.findUnique({ where: { id: accountId }, select: { urn: true } });
    const urnFilter = accountRow ? { account: { urn: accountRow.urn } } : { accountId };
    const hourly = await tx.scheduledAction.count({ where: { ...urnFilter, triedAt: { gte: new Date(now - hour) } } });
    const daily = await tx.scheduledAction.count({ where: { ...urnFilter, triedAt: { gte: new Date(now - day) } } });
    const repostCount = candidates.filter(({ kind }) => kind === "Repost" || kind === "Unrepost").length;
    const likeCount = candidates.filter(({ kind }) => kind === "Like").length;
    const repostsUsed = repostCount ? await tx.scheduledAction.count({ where: { kind: { in: ["Repost", "Unrepost"] }, triedAt: { gte: new Date(now - day) } } }) : 0;
    const likesUsed = likeCount ? await tx.scheduledAction.count({ where: { kind: "Like", triedAt: { gte: new Date(now - day) } } }) : 0;
    if (hourly + readyIds.length > 40 || daily + readyIds.length > 120 || (repostCount && repostsUsed + repostCount > 450) || (likeCount && likesUsed + likeCount > 450)) {
      return { ids: [], waitIds: readyIds, dueAt: new Date(now + (hourly + readyIds.length > 40 ? 15 * 60_000 : hour)), error: "Waiting for the action capacity to reset." };
    }
    const running = await tx.scheduledAction.findFirst({
      where: { ...urnFilter, status: "Running", startedAt: { gte: new Date(now - 5 * 60_000) } },
      select: { id: true },
    });
    if (running) return { ids: [], waitIds: readyIds, dueAt: new Date(now + 15_000), error: "Waiting for the other action on this account to finish." };
    const claimed = await tx.scheduledAction.updateManyAndReturn({
      where: { id: { in: readyIds }, status: "Planned", dueAt: { lte: new Date(now) }, account: { access: { not: null } } },
      data: { status: "Running", startedAt: new Date(now), triedAt: new Date(now), error: null },
      select: { id: true },
    });
    return { ids: claimed.map(({ id }) => id) };
  });
}

export async function executeActionBatch(ids: string[]) {
  const prepared = await Promise.allSettled(ids.map(prepareAction));
  const ready = prepared.flatMap((result) => result.status === "fulfilled" && result.value ? [result.value] : []);
  const writes = new Map<string, Promise<void>>();
  if (ready.length) {
    const accountId = ready[0].action.accountId;
    const reservation = await reserveBatch(accountId, ready.map(({ action }) => action.id));
    if (reservation.waitIds && reservation.dueAt && reservation.error) {
      const { waitIds, dueAt, error } = reservation;
      await db.scheduledAction.updateMany({
        where: { id: { in: waitIds }, status: "Planned" },
        data: { dueAt, error },
      });
    } else {
      const claimed = new Set(reservation.ids);
      // Start every eligible write in the batch with a short stagger to avoid burst spikes.
      let delayMs = 0;
      for (const item of ready) {
        if (claimed.has(item.action.id)) {
          const wait = delayMs;
          delayMs += 1200;
          writes.set(item.action.id, (async () => {
            if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
            await writeAction(item);
          })());
        }
      }
    }
  }
  return Promise.allSettled(prepared.map(async (result) => {
    if (result.status === "rejected") throw result.reason;
    if (result.value) await writes.get(result.value.action.id);
  }));
}

export async function executeAction(id: string) {
  const [result] = await executeActionBatch([id]);
  if (result.status === "rejected") throw result.reason;
}
