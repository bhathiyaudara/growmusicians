import { NextRequest, NextResponse } from "next/server";
import { auth, signInWithSoundCloud } from "../../../../auth";
import { db, deduplicateSoundCloudAccounts, ensureAdminBootstrap, ensureUserSchema } from "../../../../lib/db";
import { profileSchema, requestToken, setting, soundCloud, tokenFields } from "../../../../lib/soundcloud";
import { soundCloudOAuthCookie } from "../../../../lib/soundcloud-oauth";

export async function GET(request: NextRequest) {
  if (process.env.APP_MODE !== "live") return new Response("SoundCloud sign-in is unavailable in preview mode.", { status: 404 });
  const session = await auth();
  const { name, options } = soundCloudOAuthCookie(request);
  const [intent, owner, state, verifier] = request.cookies.get(name)?.value.split(".") ?? [];
  const code = request.nextUrl.searchParams.get("code");
  const redirect = new URL("/", setting("AUTH_URL"));
  redirect.searchParams.set("oauth", "error");

  try {
    const signIn = intent === "signin" && !owner && !session?.ownerId;
    const connect = intent === "connect" && owner && owner === session?.ownerId;
    if ((signIn || connect) && code && verifier && state && state === request.nextUrl.searchParams.get("state")) {
      const token = await requestToken({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: setting("SOUNDCLOUD_REDIRECT_URI") });
      const me = profileSchema.parse(await (await soundCloud(token.access_token, "/me")).json());
      await ensureUserSchema();
      const existing = signIn ? await db.connectedSoundCloudAccount.findFirst({ where: { urn: me.urn }, select: { ownerId: true } }) : null;
      const ownerId = signIn ? (existing?.ownerId ?? me.urn) : owner;
      if (signIn) {
        const existingUser = await db.user.findUnique({ where: { id: ownerId }, select: { suspended: true } });
        if (existingUser?.suspended) throw new Error("Account suspended");
      }
      const fields = { ...tokenFields(token), name: me.username, followers: me.followers_count ?? 0, avatar: me.avatar_url };
      await db.$transaction([
        db.user.upsert({ where: { id: ownerId }, update: {}, create: { id: ownerId } }),
        db.connectedSoundCloudAccount.upsert({ where: { ownerId_urn: { ownerId, urn: me.urn } }, update: fields, create: { ...fields, ownerId, urn: me.urn } }),
      ]);
      await ensureAdminBootstrap(ownerId);
      await deduplicateSoundCloudAccounts(connect ? ownerId : undefined);
      if (signIn) {
        const signedIn = new URL(await signInWithSoundCloud(ownerId, me.username), request.url);
        if (signedIn.origin !== redirect.origin || signedIn.pathname !== "/" || signedIn.searchParams.has("error")) throw new Error("Could not create the SoundCloud session");
        redirect.searchParams.delete("oauth");
      } else {
        redirect.searchParams.set("oauth", "connected");
      }
    }
  } catch (error) {
    console.error("SoundCloud authorization failed", error instanceof Error ? error.name : "Unknown");
  }

  const response = NextResponse.redirect(redirect, { headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  response.cookies.set(name, "", { ...options, maxAge: 0 });
  return response;
}
