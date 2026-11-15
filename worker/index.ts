import { Queue, Worker, UnrecoverableError } from "bullmq";
import IORedis from "ioredis";
import { db } from "../lib/db";
import { setting, SoundCloudError } from "../lib/soundcloud";
import { executeAction, postponeAction, TerminalActionError } from "../lib/scheduled-action";

const redis = new IORedis(setting("REDIS_URL"), { maxRetriesPerRequest: null });
const queueName = process.env.QUEUE_NAME || "growmusicians-reposts";
const queue = new Queue(queueName, { connection: redis });
const failed = new Queue(`${queueName}-failed`, { connection: redis });
async function main() {
  await queue.setGlobalConcurrency(1);
  const worker = new Worker<{ id: string }>(queueName, async (job) => {
    try {
      if (process.env.SOUNDCLOUD_WRITES === "enabled") await executeAction(job.data.id);
    } catch (error) {
      if (error instanceof SoundCloudError && error.status === 429) {
        return postponeAction(job.data.id, new Date(Math.max(Date.now() + 60_000, error.retryAt?.getTime() ?? 0)), error.message);
      }
      const terminal = error instanceof TerminalActionError || (error instanceof SoundCloudError && error.status < 500)
        || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      if (!terminal) throw error;
      const message = error instanceof TerminalActionError || error instanceof SoundCloudError ? error.message : "The worker could not verify the action.";
      await db.scheduledAction.updateMany({ where: { id: job.data.id, status: "Planned" }, data: { status: "Failed", error: message } });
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
