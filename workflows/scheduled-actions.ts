import { sleep } from "workflow";
import { db } from "../lib/db";
import { executeActionBatch, postponeAction, TerminalActionError } from "../lib/scheduled-action";
import { SoundCloudError } from "../lib/soundcloud";

const recoveryAge = 5 * 60_000;

export async function runScheduledActions(ids: string[], firstDueAt: number) {
  "use workflow";
  // The dispatcher starts this inside the schedule transaction. A short floor
  // lets the transaction commit before the first database read.
  await sleep(new Date(Math.max(firstDueAt, Date.now() + 5000)));
  for (let check = 0; check < 5; check++) {
    if (await scheduleExists(ids[0])) break;
    if (check === 4) return;
    await sleep("5s");
  }
  while (true) {
    const next = await advanceSchedule(ids);
    if (next === null) return;
    if (next > Date.now()) await sleep(new Date(next));
  }
}

async function scheduleExists(id: string) {
  "use step";
  return Boolean(await db.scheduledAction.findUnique({ where: { id }, select: { id: true } }));
}

async function advanceSchedule(ids: string[]): Promise<number | null> {
  "use step";
  const now = new Date();
  await db.scheduledAction.updateMany({
    where: { id: { in: ids }, status: "Running", startedAt: { lt: new Date(now.getTime() - recoveryAge) } },
    data: { status: "Failed", error: "The previous write outcome is uncertain. Check SoundCloud before rescheduling." },
  });
  const queued = await db.scheduledAction.findFirst({
    where: { id: { in: ids }, status: "Planned" },
    select: { id: true, accountId: true, trackUrn: true, kind: true, at: true, dueAt: true },
    orderBy: [{ dueAt: "asc" }, { id: "asc" }],
  });
  if (queued && queued.dueAt.getTime() <= now.getTime()) {
    const batch = queued.kind === "Unrepost" ? [queued] : await db.scheduledAction.findMany({
      where: {
        id: { in: ids }, status: "Planned", accountId: queued.accountId, trackUrn: queued.trackUrn,
        at: queued.at, dueAt: { lte: now }, kind: { not: "Unrepost" },
      },
      select: { id: true },
    });
    await attemptScheduledActions(batch.map(({ id }) => id));
    return 0;
  }
  const active = await db.scheduledAction.findFirst({
    where: { id: { in: ids }, status: "Running" },
    select: { startedAt: true },
    orderBy: { startedAt: "asc" },
  });
  const candidates = [queued?.dueAt.getTime(), active?.startedAt ? active.startedAt.getTime() + recoveryAge + 1000 : undefined];
  const times = candidates.filter((value): value is number => value !== undefined);
  return times.length ? Math.min(...times) : null;
}

async function attemptScheduledActions(ids: string[]) {
  const results = await executeActionBatch(ids);
  await Promise.all(results.map((result, index) => result.status === "rejected" ? handleActionError(ids[index], result.reason) : undefined));
}

async function handleActionError(id: string, error: unknown) {
  if (error instanceof SoundCloudError && error.status === 429) {
    const retryAt = new Date(Math.max(Date.now() + 60_000, error.retryAt?.getTime() ?? 0));
    await postponeAction(id, retryAt, "Waiting for SoundCloud’s rate limit to reset.");
    return;
  }
  if (error instanceof TerminalActionError || (error instanceof SoundCloudError && error.status < 500)) {
    await db.scheduledAction.updateMany({
      where: { id, status: "Planned" }, data: { status: "Failed", error: error.message },
    });
    return;
  }
  // Preserve actions whose write may already have reached SoundCloud. The
  // next step can safely retry only if the original claim never happened.
  const action = await db.scheduledAction.findUnique({ where: { id }, select: { status: true, error: true } });
  if (action?.status !== "Planned") return;
  const errorDetail = "SoundCloud preflight failed. The scheduler will retry.";
  if (action.error === errorDetail) {
    await db.scheduledAction.updateMany({
      where: { id, status: "Planned" },
      data: { status: "Failed", error: "SoundCloud could not be reached after a retry." },
    });
  } else {
    await postponeAction(id, new Date(Date.now() + 60_000), errorDetail);
  }
}
