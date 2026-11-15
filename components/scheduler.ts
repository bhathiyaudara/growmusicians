import { DateTime } from "luxon";

export const ZONE = "Asia/Colombo";
export type Track = { url: string; title: string; urn?: string; artwork?: string | null; artist?: string; artistUrn?: string; duration?: number };
export type Account = { id?: string; name: string; initials: string; followers: number; color: string; avatar?: string | null; updatedAt?: string };
export type Timing = {
  start: string;
  accountGap: number;
  trackGap: number;
  removeAfter: number;
  engagement?: {
    repost: boolean;
    like: boolean;
    follow: boolean;
    comment: boolean;
    removeDuplicates: boolean;
    sharedComment: string;
    accountComments: Record<string, string>;
  };
};
export const defaultEngagement: NonNullable<Timing["engagement"]> = {
  repost: true, like: false, follow: false, comment: false,
  removeDuplicates: true, sharedComment: "", accountComments: {},
};
export type Action = { id: string; track: string; url: string; account: string; at: string; kind: "Repost" | "Unrepost" | "Like" | "Comment" | "Follow"; accountId?: string; trackUrn?: string; targetUrn?: string; comment?: string | null; status: "Planned" | "Cancelled" | "Running" | "Completed" | "Skipped" | "Failed"; error?: string | null; executedAt?: string | null };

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

export function planSchedule(tracks: Track[], targets: Account[], timing: Timing): Action[] {
  const start = DateTime.fromISO(timing.start, { zone: ZONE });
  if (!start.isValid || ![timing.accountGap, timing.trackGap, timing.removeAfter].every((value) => Number.isInteger(value) && value >= 0 && value <= 10080)) return [];
  const options = timing.engagement ?? defaultEngagement;
  const batchGap = timing.accountGap * Math.max(0, targets.length - 1) + timing.trackGap;
  const followed = new Set<string>();
  return tracks.flatMap((track, trackIndex) => targets.flatMap((account, accountIndex): Action[] => {
    const at = start.plus({ minutes: trackIndex * batchGap + accountIndex * timing.accountGap });
    const pair = `${trackIndex}-${accountIndex}`;
    const trackKey = track.urn ?? track.url;
    const accountId = account.id ?? account.name;
    const common = { track: track.title, url: track.url, account: account.name, accountId, trackUrn: trackKey, at: at.toUTC().toISO()!, status: "Planned" } as const;
    const actions: Action[] = [];
    if (options.repost) {
      actions.push({ ...common, id: `${pair}-repost`, kind: "Repost" });
      if (timing.removeAfter) actions.push({ ...common, id: `${pair}-unrepost`, at: at.plus({ hours: timing.removeAfter }).toUTC().toISO()!, kind: "Unrepost" });
    }
    if (options.like) actions.push({ ...common, id: `${pair}-like`, kind: "Like" });
    const comment = options.accountComments[accountId]?.trim() || options.sharedComment.trim();
    if (options.comment && comment) actions.push({ ...common, id: `${pair}-comment`, kind: "Comment", comment });
    if (options.follow && (track.artistUrn || !track.urn)) {
      const trackUrl = new URL(track.url);
      const uploader = trackUrl.pathname.split("/")[1];
      const url = new URL(`/${uploader}`, trackUrl).href;
      const followKey = JSON.stringify([accountId, track.artistUrn ?? url]);
      if (!followed.has(followKey)) {
        followed.add(followKey);
        actions.push({ ...common, track: track.artist ?? uploader, url, targetUrn: track.artistUrn, id: `${pair}-follow`, kind: "Follow" });
      }
    }
    return actions;
  })).sort((a, b) => a.at.localeCompare(b.at));
}

type RepostKey = { accountId?: string; trackUrn?: string };

export function applyRepostHistory(plan: Action[], previous: RepostKey[]): Action[] {
  const key = ({ accountId, trackUrn }: RepostKey) => JSON.stringify([accountId, trackUrn]);
  const completed = new Set(previous.map(key));
  return plan.flatMap<Action>((action) => {
    if (!completed.has(key(action))) return [action];
    if (action.kind === "Repost") return [{ ...action, status: "Skipped", error: "This account reposted the track in a previous schedule." }];
    if (action.kind === "Unrepost") return [];
    return [action];
  });
}

export function formatTime(at: string) {
  return DateTime.fromISO(at).setZone(ZONE).toFormat("dd MMM yyyy, HH:mm");
}
