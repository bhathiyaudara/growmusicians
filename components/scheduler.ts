import { DateTime } from "luxon";

export const ZONE = "Asia/Colombo";
export type Track = { url: string; title: string; urn?: string; artwork?: string | null; artist?: string; duration?: number };
export type Account = { id?: string; name: string; initials: string; followers: number; color: string; avatar?: string | null; updatedAt?: string };
export type Timing = { start: string; accountGap: number; trackGap: number; removeAfter: number };
export type Template = { name: string } & Omit<Timing, "start">;
export type Action = { id: string; track: string; url: string; account: string; at: string; kind: "Repost" | "Unrepost"; status: "Planned" | "Cancelled" | "Running" | "Completed" | "Skipped" | "Failed"; error?: string | null; executedAt?: string | null };

export const accounts: Account[] = [
  { name: "Triple B", initials: "TB", followers: 6700, color: "violet" },
  { name: "Groove Selects", initials: "GS", followers: 2400, color: "mint" },
  { name: "Afterhours Radio", initials: "AR", followers: 920, color: "rose" },
];

export const examples: Track[] = [
  { title: "Afraid Of Yourself", url: "https://soundcloud.com/czar46/afraid-of-yourself" },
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

export function planSchedule(tracks: Track[], targets: Account[], timing: Timing): Action[] {
  const start = DateTime.fromISO(timing.start, { zone: ZONE });
  if (!start.isValid || ![timing.accountGap, timing.trackGap, timing.removeAfter].every((value) => Number.isInteger(value) && value >= 0 && value <= 10080)) return [];
  const batchGap = timing.accountGap * Math.max(0, targets.length - 1) + timing.trackGap;
  return tracks.flatMap((track, trackIndex) => targets.flatMap((account, accountIndex): Action[] => {
    const at = start.plus({ minutes: trackIndex * batchGap + accountIndex * timing.accountGap });
    const common = { track: track.title, url: track.url, account: account.name, status: "Planned" } as const;
    const repost: Action = { ...common, id: `${trackIndex}-${accountIndex}-repost`, at: at.toUTC().toISO()!, kind: "Repost" };
    return timing.removeAfter ? [repost, { ...common, id: `${trackIndex}-${accountIndex}-unrepost`, at: at.plus({ hours: timing.removeAfter }).toUTC().toISO()!, kind: "Unrepost" }] : [repost];
  })).sort((a, b) => a.at.localeCompare(b.at));
}

export function formatTime(at: string) {
  return DateTime.fromISO(at).setZone(ZONE).toFormat("dd MMM yyyy, HH:mm");
}
