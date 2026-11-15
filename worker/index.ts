import { Queue, Worker, UnrecoverableError } from "bullmq";
import IORedis from "ioredis";
import { db } from "../lib/db";
import { accessFor, alreadyReposted, setting, soundCloud, SoundCloudError } from "../lib/soundcloud";

const redis = new IORedis(setting("REDIS_URL"), { maxRetriesPerRequest: null });
const queueName = process.env.QUEUE_NAME || "growmusicians-reposts";
const queue = new Queue(queueName, { connection: redis });
const failed = new Queue(`${queueName}-failed`, { connection: redis });
const hour = 3600_000;
const day = 24 * hour;

async function postpone(id: string, dueAt: Date, error: string) {
  await db.scheduledAction.updateMany({
    where: { id, status: { in: ["Running", "Planned"] } },
    data: { status: "Planned", startedAt: null, dueAt, error },
  });
}

async function processAction(id: string) {
  const action = await db.scheduledAction.findUnique({
    where: { id }, include: { account: true, parent: true },
  });
  if (!action || action.status !== "Planned" || action.dueAt.getTime() > Date.now()) return;
  if (process.env.SOUNDCLOUD_WRITES !== "enabled") return;
  if (!action.account.access) throw new UnrecoverableError("SoundCloud account disconnected.");

  const finish = (status: "Skipped" | "Failed", error: string) => db.scheduledAction.updateMany({
    where: { id, status: { in: ["Planned", "Running"] } }, data: { status, error },
  });

  if (action.kind === "Unrepost" && action.parent?.status !== "Completed") {
    if (action.parent && ["Planned", "Running"].includes(action.parent.status)) {
      await postpone(id, new Date(Date.now() + 60_000), "Waiting for the original repost.");
    } else await finish("Skipped", "The scheduler did not create the original repost.");
    return;
  }

  const now = Date.now();
  if (action.kind !== "Unrepost" && now - action.at.getTime() > day) {
    await finish("Skipped", "The planned action is more than 24 hours overdue.");
    return;
  }

  const [pause, hourly, daily, shared] = await Promise.all([
    db.apiWindow.findUnique({ where: { key: "soundcloud-pause" } }),
    db.scheduledAction.count({ where: { accountId: action.accountId, triedAt: { gte: new Date(now - hour) } } }),
    db.scheduledAction.count({ where: { accountId: action.accountId, triedAt: { gte: new Date(now - day) } } }),
    db.scheduledAction.count({ where: { triedAt: { gte: new Date(now - day) } } }),
  ]);
  if (pause && pause.resetsAt.getTime() > now) return postpone(id, pause.resetsAt, "Waiting for SoundCloud’s rate limit to reset.");
  if (hourly >= 4 || daily >= 16 || shared >= 250) return postpone(id, new Date(now + (hourly >= 4 ? 15 * 60_000 : hour)), "Waiting for the action capacity to reset.");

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
  if (action.kind === "Comment" && !action.comment) throw new UnrecoverableError("Missing comment text.");
  if (action.kind === "Follow" && !action.targetUrn) throw new UnrecoverableError("Missing artist account.");

  const claimed = await db.scheduledAction.updateMany({
    where: { id, status: "Planned", account: { access: { not: null } } },
    data: { status: "Running", startedAt: new Date(), triedAt: new Date(), error: null },
  });
  if (!claimed.count) return;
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
      await finish("Skipped", "SoundCloud did not confirm creation of a new repost.");
      return;
    }
  } catch (error) {
    if (error instanceof SoundCloudError && error.status === 429) {
      const resetsAt = new Date(Math.max(Date.now() + 60_000, error.retryAt?.getTime() ?? 0));
      await db.apiWindow.upsert({ where: { key: "soundcloud-pause" }, update: { resetsAt }, create: { key: "soundcloud-pause", used: 0, resetsAt } });
      return postpone(id, resetsAt, error.message);
    }
    const message = error instanceof SoundCloudError && error.status < 500 ? error.message : "SoundCloud write outcome is uncertain. Check the account before rescheduling.";
    throw new UnrecoverableError(message);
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

async function main() {
  await queue.setGlobalConcurrency(1);
  const worker = new Worker<{ id: string }>(queueName, async (job) => {
    try {
      await processAction(job.data.id);
    } catch (error) {
      if (error instanceof SoundCloudError && error.status === 429) {
        return postpone(job.data.id, new Date(Math.max(Date.now() + 60_000, error.retryAt?.getTime() ?? 0)), error.message);
      }
      const terminal = error instanceof UnrecoverableError || (error instanceof SoundCloudError && error.status < 500)
        || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      if (!terminal) throw error;
      const message = error instanceof UnrecoverableError || error instanceof SoundCloudError ? error.message : "The worker could not verify the action.";
      await db.scheduledAction.updateMany({ where: { id: job.data.id, status: { in: ["Running", "Planned"] } }, data: { status: "Failed", error: message } });
      await failed.add("failed-action", { actionId: job.data.id, message }, { jobId: job.id });
      throw new UnrecoverableError(message);
    }
  }, { connection: redis, concurrency: 1 });
  worker.on("error", (error) => console.error("SoundCloud worker error", error.name));
  let stopping = false;
  const stop = () => { stopping = true; };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  while (!stopping) {
    try {
      if (process.env.SOUNDCLOUD_WRITES === "enabled") {
        await db.scheduledAction.updateMany({
          where: { status: "Running", startedAt: { lt: new Date(Date.now() - 5 * 60_000) } },
          data: { status: "Failed", error: "Worker stopped during a write. Check SoundCloud before rescheduling." },
        });
        const upcoming = await db.scheduledAction.findMany({
          where: { status: "Planned", dueAt: { lte: new Date(Date.now() + 60_000) } },
          orderBy: { dueAt: "asc" }, take: 250,
        });
        await queue.addBulk(upcoming.map(({ id, dueAt }) => ({
          name: "soundcloud-action", data: { id }, opts: {
            jobId: `${id}-${dueAt.getTime()}`, delay: Math.max(0, dueAt.getTime() - Date.now()),
            attempts: 4, backoff: { type: "exponential", delay: 5000 },
            removeOnComplete: { age: 86400, count: 5000 }, removeOnFail: { age: 604800, count: 5000 },
          },
        })));
      }
    } catch (error) {
      console.error("Could not scan scheduled actions", error instanceof Error ? error.name : "Unknown");
    }
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  await worker.close();
  await Promise.all([queue.close(), failed.close(), db.$disconnect()]);
  await redis.quit();
}
main().catch((error) => { console.error("Worker could not start", error.name); process.exit(1); });
