import { DateTime, IANAZone } from "luxon";

export const ZONE = "Asia/Colombo";
export type Track = { url: string; title: string; urn?: string; artwork?: string | null; artist?: string; artistUrn?: string; duration?: number };
export type Account = { id?: string; name: string; initials: string; followers: number; color: string; avatar?: string | null; updatedAt?: string };
export type Engagement = {
  repost: boolean;
  like: boolean;
  follow: boolean;
  comment: boolean;
  repostLimit?: number | null;
  likeLimit?: number | null;
  commentLimit?: number | null;
  followLimit?: number | null;
  removeDuplicates: boolean;
  sharedComment: string;
  accountComments: Record<string, string>;
};
export type TrackScheduleSettings = {
  start?: string;
  startOffset?: number;
  accountGap?: number;
  removeAfter?: number;
  accounts?: string[];
  engagement?: Engagement;
};
export type Timing = {
  start: string;
  timeZone?: string;
  startOffset?: number;
  accountGap: number;
  trackGap: number;
  /** Minutes the campaign should finish within. Replaces accountGap spacing when set. */
  duration?: number;
  removeAfter: number;
  engagement?: Engagement;
  trackSettings?: Record<string, TrackScheduleSettings>;
};
export const defaultEngagement: Engagement = {
  repost: true, like: false, follow: false, comment: false,
  repostLimit: null, likeLimit: null, commentLimit: null, followLimit: null,
  removeDuplicates: true, sharedComment: "", accountComments: {},
};
export type Action = { id: string; track: string; url: string; account: string; at: string; kind: "Repost" | "Unrepost" | "Like" | "Comment" | "Follow"; accountId?: string; trackUrn?: string; targetUrn?: string; comment?: string | null; removeDuplicates?: boolean; removeAfter?: number; status: "Planned" | "Cancelled" | "Running" | "Completed" | "Skipped" | "Failed"; error?: string | null; executedAt?: string | null; dueAt?: string };

export const accounts: Account[] = [
  { name: "Triple B", initials: "TB", followers: 6700, color: "violet" },
  { name: "Groove Selects", initials: "GS", followers: 2400, color: "mint" },
  { name: "Afterhours Radio", initials: "AR", followers: 920, color: "rose" },
];

export const examples: Track[] = [
  { title: "Afraid Of Yourself", artist: "Czar", url: "https://soundcloud.com/czar46/afraid-of-yourself" },
];

export function parseTrack(value: string): Track | null {
  try {
    const url = new URL(value.trim());
    if (!["soundcloud.com", "www.soundcloud.com"].includes(url.hostname) || url.protocol !== "https:" || url.username || url.password || url.port) return null;
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length !== 2 || !parts.every((part) => /^[a-z0-9_-]+$/i.test(part))) return null;
    const title = parts[1].replace(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
    return { url: `https://soundcloud.com/${parts.join("/")}`, title };
  } catch {
    return null;
  }
}

export function normalizeTrackLink(input: string): string | null {
  if (input.length > 500) return null;
  const value = input.trim();
  const full = /^(?:www\.|on\.)?soundcloud\.com\//i.test(value) ? `https://${value}` : value;
  const track = parseTrack(full);
  if (track) return track.url;
  try {
    const url = new URL(full);
    return url.origin === "https://on.soundcloud.com" && !url.username && !url.password && /^\/[a-z0-9_-]+\/?$/i.test(url.pathname)
      ? `https://on.soundcloud.com${url.pathname}`
      : null;
  } catch {
    return null;
  }
}

export const localTimeFormat = "yyyy-MM-dd'T'HH:mm";

export function isTimeZone(value: unknown): value is string {
  return typeof value === "string" && IANAZone.isValidZone(value);
}

export function scheduleStartOptions(start: string, timeZone: string) {
  const normalizedStart = start.trim().slice(0, 16);
  if (!isTimeZone(timeZone) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(normalizedStart)) return [];
  const local = DateTime.fromISO(normalizedStart, { zone: timeZone });
  // Luxon normalizes a skipped clock time forward, so check the round trip.
  if (!local.isValid || local.toFormat(localTimeFormat) !== normalizedStart) return [];
  return local.getPossibleOffsets().sort((a, b) => a.toMillis() - b.toMillis());
}

export function resolveScheduleStart(timing: Pick<Timing, "start" | "timeZone" | "startOffset">) {
  const options = scheduleStartOptions(timing.start, timing.timeZone ?? ZONE);
  return timing.startOffset === undefined ? options[0] : options.find((option) => option.offset === timing.startOffset);
}

export function getTrackKey(track: Pick<Track, "urn" | "url">): string {
  return track.urn ?? track.url;
}

export function getEffectiveTrackSettings(
  track: Pick<Track, "urn" | "url">,
  timing: Timing,
  defaultAccounts: string[],
) {
  const override = (track.urn ? timing.trackSettings?.[track.urn] : undefined) ?? timing.trackSettings?.[track.url];
  const baseEngagement = timing.engagement ?? defaultEngagement;
  const engagement: Engagement = override?.engagement
    ? {
        ...defaultEngagement,
        ...override.engagement,
        accountComments: { ...override.engagement.accountComments },
      }
    : {
        ...defaultEngagement,
        ...baseEngagement,
        accountComments: { ...baseEngagement.accountComments },
      };
  return {
    custom: Boolean(override),
    start: override?.start ?? "",
    startOffset: override?.start ? override.startOffset : undefined,
    accountGap: override?.accountGap ?? timing.accountGap,
    removeAfter: override?.removeAfter ?? timing.removeAfter,
    accounts: override?.accounts ? [...override.accounts] : [...defaultAccounts],
    engagement,
  };
}

/**
 * Rotate the account pool and place prioritized (unfollowed) accounts first so all
 * overlapping actions on a track are performed by the same accounts whenever possible.
 */
function buildOrderedTrackPool(
  trackTargets: Account[],
  offset: number,
  prioritizedKeys?: Set<string>,
): Account[] {
  if (!trackTargets.length) return [];
  const startIndex = ((offset % trackTargets.length) + trackTargets.length) % trackTargets.length;
  const rotated = [...trackTargets.slice(startIndex), ...trackTargets.slice(0, startIndex)];
  if (!prioritizedKeys?.size) return rotated;
  const priority = rotated.filter((account) => prioritizedKeys.has(account.id ?? account.name));
  const fallback = rotated.filter((account) => !prioritizedKeys.has(account.id ?? account.name));
  return [...priority, ...fallback];
}

function createSeededRng(seedInput: string): () => number {
  let state = 2166136261;
  for (let i = 0; i < seedInput.length; i += 1) {
    state ^= seedInput.charCodeAt(i);
    state = Math.imul(state, 16777619);
  }
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithRng<T>(items: T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Spread active accounts evenly and randomly across all timeline slots using stratified
 * bucketing by action tier so overlapping superfans are distributed naturally over the full schedule.
 */
function distributeAccountsAcrossSlots(
  activeTrackTargets: Account[],
  counts: number[],
  rng: () => number,
): Account[] {
  const nTotal = activeTrackTargets.length;
  if (nTotal <= 1) return [...activeTrackTargets];

  const tiers = [...new Set(counts.filter((count) => count > 0 && count < nTotal).concat(nTotal))].sort((a, b) => a - b);
  const used = new Array<boolean>(nTotal).fill(false);
  const result = new Array<Account>(nTotal);
  let prevCount = 0;

  for (const targetCount of tiers) {
    const tierAccounts = shuffleWithRng(activeTrackTargets.slice(prevCount, targetCount), rng);
    prevCount = targetCount;
    if (!tierAccounts.length) continue;

    if (targetCount === nTotal) {
      const remainingSlots: number[] = [];
      for (let i = 0; i < nTotal; i += 1) {
        if (!used[i]) remainingSlots.push(i);
      }
      const shuffledSlots = shuffleWithRng(remainingSlots, rng);
      for (let i = 0; i < tierAccounts.length; i += 1) {
        const slot = shuffledSlots[i];
        used[slot] = true;
        result[slot] = tierAccounts[i];
      }
      continue;
    }

    const buckets = Array.from({ length: targetCount }, (_, index) => {
      const start = Math.floor((index * nTotal) / targetCount);
      const end = Math.max(start, Math.floor(((index + 1) * nTotal) / targetCount) - 1);
      let occupiedCount = 0;
      const freeSlots: number[] = [];
      for (let slot = start; slot <= end; slot += 1) {
        if (used[slot]) occupiedCount += 1;
        else freeSlots.push(slot);
      }
      return { index, width: end - start + 1, occupiedCount, freeSlots, randKey: rng() };
    });

    const chosenBuckets = buckets
      .filter((bucket) => bucket.freeSlots.length > 0)
      .sort((a, b) => a.occupiedCount - b.occupiedCount || a.randKey - b.randKey)
      .slice(0, tierAccounts.length)
      .sort((a, b) => a.index - b.index);

    const chosenSlots: number[] = [];
    let lastChosen = -Infinity;
    for (const bucket of chosenBuckets) {
      const minGap = Math.max(2, Math.floor(bucket.width * 0.35));
      const spaced = bucket.freeSlots.filter((slot) => slot - lastChosen >= minGap);
      const pool = spaced.length ? spaced : bucket.freeSlots;
      const slot = pool[Math.floor(rng() * pool.length)];
      used[slot] = true;
      chosenSlots.push(slot);
      lastChosen = slot;
    }

    if (chosenSlots.length < tierAccounts.length) {
      const leftovers: number[] = [];
      for (let i = 0; i < nTotal; i += 1) {
        if (!used[i]) leftovers.push(i);
      }
      const extraSlots = shuffleWithRng(leftovers, rng).slice(0, tierAccounts.length - chosenSlots.length);
      for (const slot of extraSlots) {
        used[slot] = true;
        chosenSlots.push(slot);
      }
    }

    for (let i = 0; i < tierAccounts.length; i += 1) {
      result[chosenSlots[i]] = tierAccounts[i];
    }
  }

  return result;
}

/**
 * Uneven random offsets (ms) that keep the given order and stay inside the window.
 * Each gap is between 0.35x and 1.65x the others' weight, so times never repeat on
 * a fixed beat but also never bunch up in one corner of the window.
 */
export function randomOffsets(count: number, durationMs: number, rng: () => number): number[] {
  const weights = Array.from({ length: count + 1 }, () => 0.35 + rng() * 1.3);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let used = 0;
  return weights.slice(0, count).map((weight) => {
    used += weight;
    return Math.floor((used / total) * durationMs);
  });
}

export function planSchedule(
  tracks: Track[],
  targets: Account[],
  timing: Timing,
  allAccounts: Account[] = targets,
): Action[] {
  if (!Number.isInteger(timing.trackGap) || timing.trackGap < 1 || timing.trackGap > 10080) return [];
  if (timing.duration !== undefined && (!Number.isInteger(timing.duration) || timing.duration < 10 || timing.duration > 43200)) return [];
  const defaultAccountKeys = targets.map((account) => account.id ?? account.name);
  const allByKey = new Map(allAccounts.map((account) => [account.id ?? account.name, account]));
  const needsGlobalStart = tracks.some((track) => !getEffectiveTrackSettings(track, timing, defaultAccountKeys).start);
  const resolvedGlobal = resolveScheduleStart(timing);
  if (needsGlobalStart && !resolvedGlobal) return [];

  const now = Date.now();
  const clampStart = (dt: DateTime) =>
    dt.toMillis() <= now && dt.toMillis() >= now - 15 * 60_000
      ? DateTime.fromMillis(now, { zone: dt.zone }).startOf("second")
      : dt;

  let nextBatchStart = resolvedGlobal ? clampStart(resolvedGlobal) : undefined;
  let poolOffset = 0;
  const followed = new Set<string>();
  const planned: Action[] = [];

  for (let trackIndex = 0; trackIndex < tracks.length; trackIndex += 1) {
    const track = tracks[trackIndex];
    const eff = getEffectiveTrackSettings(track, timing, defaultAccountKeys);
    if (
      !Number.isInteger(eff.accountGap) ||
      eff.accountGap < 1 ||
      eff.accountGap > 10080 ||
      !Number.isInteger(eff.removeAfter) ||
      eff.removeAfter < 0 ||
      eff.removeAfter > 10080
    ) {
      return [];
    }

    let trackStart: DateTime | undefined;
    if (eff.start) {
      const resolvedTrack = resolveScheduleStart({
        start: eff.start,
        timeZone: timing.timeZone,
        startOffset: eff.startOffset,
      });
      if (!resolvedTrack) return [];
      trackStart = clampStart(resolvedTrack);
    } else {
      trackStart = nextBatchStart;
    }
    if (!trackStart) return [];

    const trackTargets = eff.accounts.flatMap((key) => allByKey.get(key) ?? []);
    const options = eff.engagement;
    const trackKey = getTrackKey(track);
    const commentLines = options.sharedComment.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

    const canFollow = options.follow && (track.artistUrn || !track.urn);
    let followTargetUrl = "";
    let followUploader = "";
    let followTargetKey = "";
    if (canFollow) {
      const parsedTrackUrl = new URL(track.url);
      followUploader = parsedTrackUrl.pathname.split("/")[1];
      followTargetUrl = new URL(`/${followUploader}`, parsedTrackUrl).href;
      followTargetKey = track.artistUrn ?? followTargetUrl;
    }
    const unfollowedTargets = canFollow
      ? new Set(
          trackTargets
            .map((account) => account.id ?? account.name)
            .filter((accountId) => !followed.has(JSON.stringify([accountId, followTargetKey]))),
        )
      : undefined;

    const orderedPool = buildOrderedTrackPool(trackTargets, poolOffset, unfollowedTargets);
    const repostCount = options.repost ? Math.min(orderedPool.length, options.repostLimit ?? orderedPool.length) : 0;
    const likeCount = options.like ? Math.min(orderedPool.length, options.likeLimit ?? orderedPool.length) : 0;
    const commentCount = options.comment
      ? Math.min(orderedPool.length, options.commentLimit ?? commentLines.length, commentLines.length)
      : 0;
    const followCount = canFollow ? Math.min(orderedPool.length, options.followLimit ?? orderedPool.length) : 0;

    const accountKeys = orderedPool.map((account) => account.id ?? account.name);
    const repostAccounts = new Set(accountKeys.slice(0, repostCount));
    const likeAccounts = new Set(accountKeys.slice(0, likeCount));
    const commentAccounts = new Set(accountKeys.slice(0, commentCount));
    const followAccounts = new Set(accountKeys.slice(0, followCount));

    const maxActiveCount = Math.max(repostCount, likeCount, commentCount, followCount);
    const activeTrackTargets = orderedPool.slice(0, maxActiveCount);
    poolOffset += maxActiveCount;

    // With a duration, every track shares the same window.
    nextBatchStart = timing.duration ? trackStart : trackStart.plus({
      minutes: eff.accountGap * Math.max(0, activeTrackTargets.length - 1) + timing.trackGap,
    });

    const rng = createSeededRng(
      [
        trackKey,
        trackStart.toMillis(),
        eff.accountGap,
        timing.duration ?? 0,
        repostCount,
        likeCount,
        commentCount,
        followCount,
        activeTrackTargets.map((account) => account.id ?? account.name).join(","),
      ].join("|"),
    );
    const scheduledAccounts = distributeAccountsAcrossSlots(
      activeTrackTargets,
      [repostCount, likeCount, commentCount, followCount],
      rng,
    );

    const offsets = timing.duration ? randomOffsets(scheduledAccounts.length, timing.duration * 60_000, rng) : null;
    let commentCounter = 0;
    for (let slotIndex = 0; slotIndex < scheduledAccounts.length; slotIndex += 1) {
      const account = scheduledAccounts[slotIndex];
      const jitterSeconds = slotIndex === 0 ? 0 : Math.floor(rng() * Math.min(45, Math.max(1, eff.accountGap * 45)));
      const at = offsets
        ? trackStart.plus({ milliseconds: offsets[slotIndex] })
        : trackStart.plus({ minutes: slotIndex * eff.accountGap, seconds: jitterSeconds });
      const pair = `${trackIndex}-${slotIndex}`;
      const accountId = account.id ?? account.name;
      const common = {
        track: track.title,
        url: track.url,
        account: account.name,
        accountId,
        trackUrn: trackKey,
        at: at.toUTC().toISO()!,
        status: "Planned",
      } as const;

      if (repostAccounts.has(accountId)) {
        planned.push({
          ...common,
          id: `${pair}-repost`,
          kind: "Repost",
          removeDuplicates: options.removeDuplicates,
          removeAfter: eff.removeAfter,
        });
        if (eff.removeAfter) {
          planned.push({
            ...common,
            id: `${pair}-unrepost`,
            at: at.plus({ hours: eff.removeAfter }).toUTC().toISO()!,
            kind: "Unrepost",
            removeDuplicates: options.removeDuplicates,
          });
        }
      }
      if (likeAccounts.has(accountId)) {
        planned.push({ ...common, id: `${pair}-like`, kind: "Like" });
      }
      if (!offsets && commentAccounts.has(accountId)) {
        const comment = commentLines[commentCounter];
        commentCounter += 1;
        if (comment) {
          planned.push({ ...common, id: `${pair}-comment`, kind: "Comment", comment });
        }
      }
      if (canFollow && followAccounts.has(accountId)) {
        const followKey = JSON.stringify([accountId, followTargetKey]);
        if (!followed.has(followKey)) {
          followed.add(followKey);
          planned.push({
            ...common,
            track: track.artist ?? followUploader,
            url: followTargetUrl,
            targetUrn: track.artistUrn,
            id: `${pair}-follow`,
            kind: "Follow",
          });
        }
      }
    }

    // With a duration, comments get their own random times across the whole window
    // instead of firing together with the reposts. Commenters are picked at random
    // from accounts that also repost or like the track; others only fill a shortfall.
    if (timing.duration && commentCount) {
      const engaged = (account: Account) => repostAccounts.has(account.id ?? account.name) || likeAccounts.has(account.id ?? account.name);
      const commenters = [
        ...shuffleWithRng(orderedPool.filter(engaged), rng),
        ...shuffleWithRng(orderedPool.filter((account) => !engaged(account)), rng),
      ].slice(0, commentCount);
      const commentOffsets = randomOffsets(commentCount, timing.duration * 60_000, rng);
      commenters.forEach((account, index) => {
        planned.push({
          track: track.title,
          url: track.url,
          account: account.name,
          accountId: account.id ?? account.name,
          trackUrn: trackKey,
          at: trackStart.plus({ milliseconds: commentOffsets[index] }).toUTC().toISO()!,
          status: "Planned",
          id: `${trackIndex}-${index}-comment`,
          kind: "Comment",
          comment: commentLines[index],
        });
      });
    }
  }

  return planned.sort((a, b) => a.at.localeCompare(b.at));
}

type RepostKey = { accountId?: string; trackUrn?: string };

export function applyRepostHistory(plan: Action[], previous: RepostKey[]): Action[] {
  const key = ({ accountId, trackUrn }: RepostKey) => JSON.stringify([accountId, trackUrn]);
  const completed = new Set(previous.map(key));
  const skippedPairs = new Set(
    plan
      .filter((action) => action.kind === "Repost" && action.removeDuplicates !== false && completed.has(key(action)))
      .map(key),
  );
  return plan.flatMap<Action>((action) => {
    const pairKey = key(action);
    if (action.kind === "Repost" && action.removeDuplicates !== false && completed.has(pairKey)) {
      return [{ ...action, status: "Skipped", error: "This account reposted the track in a previous schedule." }];
    }
    if (action.kind === "Unrepost" && skippedPairs.has(pairKey)) {
      return [];
    }
    return [action];
  });
}

export function formatTime(at: string, timeZone: string) {
  return DateTime.fromISO(at).setZone(timeZone).toFormat("dd MMM yyyy, HH:mm 'UTC'ZZ");
}
