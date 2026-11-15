import { db } from "./db";
import { accessFor, alreadyReposted, soundCloud, SoundCloudError } from "./soundcloud";

const hour = 3600_000;
const day = 24 * hour;

export async function postponeAction(id: string, dueAt: Date, error: string, status: "Planned" | "Running" = "Planned") {
  await db.scheduledAction.updateMany({
    where: { id, status },
    data: { status: "Planned", startedAt: null, dueAt, error },
  });
}

export class TerminalActionError extends Error {}

export async function executeAction(id: string, manualOwnerId?: string) {
  const action = await db.scheduledAction.findFirst({
    where: { id, ...(manualOwnerId ? { account: { ownerId: manualOwnerId } } : {}) }, include: { account: true, parent: true },
  });
  if (!action || action.status !== "Planned" || action.dueAt.getTime() > Date.now()) return;
  if (!action.account.access) throw new TerminalActionError("SoundCloud account disconnected.");

  const finish = (status: "Skipped" | "Failed", error: string, from: "Planned" | "Running" = "Planned") => db.scheduledAction.updateMany({
    where: { id, status: from }, data: { status, error },
  });

  if (action.kind === "Unrepost" && action.parent?.status !== "Completed") {
    if (action.parent && ["Planned", "Running"].includes(action.parent.status)) {
      await postponeAction(id, new Date(Date.now() + 60_000), "Waiting for the original repost.");
    } else await finish("Skipped", "The scheduler did not create the original repost.");
    return;
  }

  const now = Date.now();
  if (!manualOwnerId && action.kind !== "Unrepost" && now - action.at.getTime() > day) {
    await finish("Skipped", "The planned action is more than 24 hours overdue.");
    return;
  }

  if (action.kind === "Repost" && action.removeDuplicates) {
    const previous = await db.scheduledAction.findFirst({
      where: { accountId: action.accountId, trackUrn: action.trackUrn, kind: "Repost", status: "Completed" },
      select: { id: true },
    });
    if (previous) {
      await finish("Skipped", "This account reposted the track in a previous schedule.");
      return;
    }
  }
  if (action.kind === "Follow" && action.targetUrn === action.account.urn) {
    await finish("Skipped", "An account cannot follow itself.");
    return;
  }

  const token = await accessFor(action.accountId);
  if (action.kind === "Repost" || action.kind === "Unrepost") {
    const exists = await alreadyReposted(token, action.trackUrn);
    if (action.kind === "Repost" && exists) {
      await finish("Skipped", "This track already has a repost on the account.");
      return;
    }
    if (action.kind === "Unrepost" && !exists) {
      await finish("Skipped", "The repost is already absent.");
      return;
    }
  }
  if (action.kind === "Comment" && !action.comment) throw new TerminalActionError("Missing comment text.");
  if (action.kind === "Follow" && !action.targetUrn) throw new TerminalActionError("Missing artist account.");

  const claim = await db.$transaction(async (tx) => {
    // Serialize capacity reservations across the web route and the worker.
    await tx.$queryRaw`SELECT 1::int AS locked FROM pg_advisory_xact_lock(719407231)`;
    const now = Date.now();
    const pause = await tx.apiWindow.findUnique({ where: { key: "soundcloud-pause" } });
    if (pause && pause.resetsAt.getTime() > now) {
      return { dueAt: pause.resetsAt, error: "Waiting for SoundCloud’s rate limit to reset." };
    }
    const daily = await tx.scheduledAction.count({ where: { accountId: action.accountId, triedAt: { gte: new Date(now - day) } } });
    const hourly = await tx.scheduledAction.count({ where: { accountId: action.accountId, triedAt: { gte: new Date(now - hour) } } });
    const shared = await tx.scheduledAction.count({ where: { triedAt: { gte: new Date(now - day) } } });
    if (hourly >= 4 || daily >= 16 || shared >= 250) {
      return { dueAt: new Date(now + (hourly >= 4 ? 15 * 60_000 : hour)), error: "Waiting for the action capacity to reset." };
    }
    const running = await tx.scheduledAction.findFirst({
      where: { accountId: action.accountId, status: "Running", startedAt: { gte: new Date(now - 5 * 60_000) } },
      select: { id: true },
    });
    if (running) return { dueAt: new Date(now + 15_000), error: "Waiting for the other action on this account to finish." };
    const claimed = await tx.scheduledAction.updateMany({
      where: { id, status: "Planned", dueAt: { lte: new Date(now) }, account: { access: { not: null } } },
      data: { status: "Running", startedAt: new Date(now), triedAt: new Date(now), error: null },
    });
    return claimed.count ? true : null;
  });
  if (claim === null) return;
  if (claim !== true) return postponeAction(id, claim.dueAt, claim.error);

  try {
    const track = encodeURIComponent(action.trackUrn);
    const request = {
      Repost: { path: `/reposts/tracks/${track}`, method: "POST" },
      Unrepost: { path: `/reposts/tracks/${track}`, method: "DELETE" },
      Like: { path: `/likes/tracks/${track}`, method: "POST" },
      Comment: { path: `/tracks/${track}/comments`, method: "POST", body: { comment: { body: action.comment } } },
      Follow: { path: `/me/followings/${encodeURIComponent(action.targetUrn ?? "")}`, method: "PUT" },
    }[action.kind];
    const response = await soundCloud(token, request.path, request.method, request.body);
    if (action.kind === "Repost" && response.status !== 201) {
      await finish("Skipped", "SoundCloud did not confirm creation of a new repost.", "Running");
      return;
    }
  } catch (error) {
    if (error instanceof SoundCloudError && error.status === 429) {
      const resetsAt = new Date(Math.max(Date.now() + 60_000, error.retryAt?.getTime() ?? 0));
      await db.apiWindow.upsert({ where: { key: "soundcloud-pause" }, update: { resetsAt }, create: { key: "soundcloud-pause", used: 0, resetsAt } });
      return postponeAction(id, resetsAt, error.message, "Running");
    }
    const message = error instanceof SoundCloudError && error.status < 500 ? error.message : "SoundCloud write outcome is uncertain. Check the account before rescheduling.";
    await finish("Failed", message, "Running");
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
