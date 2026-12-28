import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";
import { db } from "./db";
import { parseTrack } from "../components/scheduler";

export const API = "https://api.soundcloud.com";
export const TOKEN_URL = "https://secure.soundcloud.com/oauth/token";

export function setting(key: string) {
  const value = process.env[key];
  if (!value) throw new Error(`Missing setting ${key}`);
  return value;
}

const getKey = () => {
  const key = Buffer.from(setting("TOKEN_ENCRYPTION_KEY"), "base64");
  if (key.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must decode to 32 bytes");
  return key;
};

export function encrypt(value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getKey(), iv);
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
}

function decrypt(value: string) {
  const bytes = Buffer.from(value, "base64url");
  const cipher = createDecipheriv("aes-256-gcm", getKey(), bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
}

export class SoundCloudError extends Error {
  constructor(public status: number, public retryAt?: Date, detail?: string) { super(`SoundCloud returned HTTP ${status}${detail ? `: ${detail}` : ""}`); }
}

/** The reason SoundCloud gives in an error response, shortened for the action log. */
export function errorDetail(text: string) {
  let messages: string[] = [];
  try {
    const data = JSON.parse(text);
    const list = Array.isArray(data?.errors) ? data.errors.map((item: { error_message?: unknown }) => item?.error_message) : [];
    messages = [data?.message, data?.error, ...list].filter((value): value is string => typeof value === "string" && value.trim() !== "");
  } catch {
    // Not JSON: fall through to the raw reply.
  }
  // An unfamiliar reply is still shown, so a failure can be diagnosed from the log.
  const raw = text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return ([...new Set(messages)].join("; ") || raw || "no reason given").slice(0, 200);
}

function retryDate(headers: Headers) {
  const after = headers.get("retry-after");
  const reset = headers.get("x-ratelimit-reset");
  if (after && /^\d+$/.test(after)) return new Date(Date.now() + Number(after) * 1000);
  const date = after ?? reset;
  if (date && /^\d+$/.test(date)) return new Date(Number(date) * 1000);
  const parsed = date ? Date.parse(date) : NaN;
  return Number.isFinite(parsed) ? new Date(parsed) : new Date(Date.now() + 60_000);
}

export async function requestToken(parameters: Record<string, string>) {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ ...parameters, client_id: setting("SOUNDCLOUD_CLIENT_ID"), client_secret: setting("SOUNDCLOUD_CLIENT_SECRET") }),
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) throw new SoundCloudError(response.status, retryDate(response.headers));
  return z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1).optional(), expires_in: z.number().positive().default(3600) }).parse(await response.json());
}

export function tokenFields(token: Awaited<ReturnType<typeof requestToken>>, fallbackRefresh?: string | null) {
  const refresh = token.refresh_token ? encrypt(token.refresh_token) : fallbackRefresh ?? null;
  if (!refresh) throw new Error("Missing SoundCloud refresh token");
  return { access: encrypt(token.access_token), refresh, expiresAt: new Date(Date.now() + token.expires_in * 1000) };
}

export async function accessFor(id: string, force = false) {
  const account = await db.connectedSoundCloudAccount.findUniqueOrThrow({ where: { id } });
  if (!force && account.access && account.expiresAt.getTime() > Date.now() + 300_000) return decrypt(account.access);

  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "ConnectedSoundCloudAccount" WHERE urn = ${account.urn} FOR UPDATE`;
    const fresh = await tx.connectedSoundCloudAccount.findUniqueOrThrow({ where: { id } });
    if (!fresh.refresh || !fresh.access) throw new Error("Account disconnected");
    const siblings = await tx.connectedSoundCloudAccount.findMany({
      where: { urn: fresh.urn, access: { not: null }, refresh: { not: null } },
      orderBy: [{ expiresAt: "desc" }, { updatedAt: "desc" }],
    });
    const newest = siblings[0] ?? fresh;
    if (!force && newest.access && newest.expiresAt.getTime() > Date.now() + 300_000) {
      if (fresh.expiresAt.getTime() <= Date.now() + 300_000 && newest.refresh) {
        await tx.connectedSoundCloudAccount.updateMany({
          where: { urn: fresh.urn, access: { not: null } },
          data: { access: newest.access, refresh: newest.refresh, expiresAt: newest.expiresAt },
        });
      }
      return decrypt(newest.access);
    }
    const candidates = [...new Set([newest.refresh, fresh.refresh, ...siblings.map((s) => s.refresh)].filter((value): value is string => Boolean(value)))];
    let lastError: unknown;
    for (const candidate of candidates) {
      try {
        const tokens = await requestToken({ grant_type: "refresh_token", refresh_token: decrypt(candidate) });
        const nextFields = tokenFields(tokens, candidate);
        await tx.connectedSoundCloudAccount.updateMany({
          where: { urn: fresh.urn, access: { not: null } },
          data: nextFields,
        });
        return tokens.access_token;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError ?? new Error("Account refresh failed");
  }, { timeout: 14_000 });
}

async function claimRequest() {
  const rows = await db.$queryRaw<{ used: number }[]>`
    INSERT INTO "ApiWindow" ("key", "used", "resetsAt") VALUES ('soundcloud-general', 1, NOW() + INTERVAL '1 minute')
    ON CONFLICT ("key") DO UPDATE
      SET "used" = CASE WHEN "ApiWindow"."resetsAt" <= NOW() THEN 1 ELSE "ApiWindow"."used" + 1 END,
          "resetsAt" = CASE WHEN "ApiWindow"."resetsAt" <= NOW() THEN NOW() + INTERVAL '1 minute' ELSE "ApiWindow"."resetsAt" END
      WHERE "ApiWindow"."used" < 85 OR "ApiWindow"."resetsAt" <= NOW()
    RETURNING "used"`;
  if (!rows.length) throw new SoundCloudError(429, new Date(Date.now() + 60_000));
}

export async function soundCloud(token: string, path: string, method = "GET", body?: object) {
  const url = new URL(path, API);
  if (url.origin !== API) throw new Error("Invalid SoundCloud API location");
  await claimRequest();
  const response = await fetch(url, { method, headers: { Authorization: `OAuth ${token}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, redirect: "manual", signal: AbortSignal.timeout(8000), cache: "no-store" });
  const remaining = response.headers.get("x-ratelimit-remaining");
  if (remaining && /^\d+$/.test(remaining) && Number(remaining) <= 2) {
    const resetsAt = retryDate(response.headers);
    await db.apiWindow.upsert({ where: { key: "soundcloud-pause" }, update: { resetsAt }, create: { key: "soundcloud-pause", used: 0, resetsAt } });
  }
  if (!response.ok && !(url.pathname === "/resolve" && method === "GET" && response.status === 302)) throw new SoundCloudError(response.status, retryDate(response.headers), errorDetail(await response.text().catch(() => "")));
  return response;
}

export const profileSchema = z.object({ urn: z.string().regex(/^soundcloud:users:\d+$/), username: z.string().min(1), followers_count: z.number().int().nonnegative().optional(), avatar_url: z.url().nullable().optional() });
const trackSchema = z.object({
  urn: z.string().regex(/^soundcloud:tracks:\d+$/),
  title: z.string().min(1),
  artwork_url: z.url().nullable().optional(),
  duration: z.number().optional(),
  permalink_url: z.url(),
  sharing: z.string().optional(),
  user: z.object({ username: z.string(), urn: z.string().regex(/^soundcloud:users:\d+$/).optional() }).optional(),
});

function trackMetadata(value: unknown) {
  const parsed = trackSchema.safeParse(value);
  if (!parsed.success || parsed.data.sharing === "private") return null;
  const track = parsed.data;
  const permalink = parseTrack(track.permalink_url);
  if (!permalink) return null;
  return { urn: track.urn, title: track.title, url: permalink.url, artwork: track.artwork_url, artist: track.user?.username, artistUrn: track.user?.urn, duration: track.duration };
}

export async function resolveTrack(token: string, url: string) {
  const response = await soundCloud(token, `/resolve?url=${encodeURIComponent(url)}`);
  const location = response.headers.get("location");
  const resolved = response.status === 302 && location ? await soundCloud(token, location) : response;
  const track = trackMetadata(await resolved.json());
  if (!track) throw new SoundCloudError(404);
  return track;
}

export async function searchTracks(token: string, query: string) {
  const params = new URLSearchParams({ q: query, linked_partitioning: "true", limit: "8" });
  const response = await soundCloud(token, `/tracks?${params}`);
  const result = z.object({ collection: z.array(z.unknown()) }).parse(await response.json());
  const tracks = result.collection.map(trackMetadata).filter((track) => track !== null);
  return [...new Map(tracks.map((track) => [track.urn, track])).values()];
}

export async function alreadyReposted(token: string, urn: string) {
  let next: string | null = "/me/reposts/tracks?linked_partitioning=true&limit=200";
  const pageSchema = z.object({ collection: z.array(z.object({ urn: z.string() })), next_href: z.string().nullable().optional() });
  for (let page = 0; next && page < 5; page++) {
    const response = await soundCloud(token, next);
    const tracks = pageSchema.parse(await response.json());
    if (tracks.collection.some((track) => track.urn === urn)) return true;
    next = tracks.next_href ?? null;
  }
  if (next) throw new Error("Could not verify existing reposts");
  return false;
}
