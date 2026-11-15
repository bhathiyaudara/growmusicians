import { NextRequest, NextResponse } from "next/server";
import { auth } from "../../../../auth";
import { db } from "../../../../lib/db";
import { profileSchema, requestToken, setting, soundCloud, tokenFields } from "../../../../lib/soundcloud";

export async function GET(request: NextRequest) {
  const session = await auth();
  const [owner, state, verifier] = request.cookies.get("gm-sc-oauth")?.value.split(".") ?? [];
  const code = request.nextUrl.searchParams.get("code");
  const redirect = new URL("/", request.url);
  redirect.searchParams.set("oauth", "error");
  try {
    if (code && verifier && owner && owner === session?.ownerId && state === request.nextUrl.searchParams.get("state")) {
      const token = await requestToken({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: setting("SOUNDCLOUD_REDIRECT_URI") });
      const me = profileSchema.parse(await (await soundCloud(token.access_token, "/me")).json());
      const fields = { ...tokenFields(token), name: me.username, followers: me.followers_count ?? 0, avatar: me.avatar_url };
      await db.$transaction([
        db.user.upsert({ where: { id: owner }, update: {}, create: { id: owner } }),
        db.connectedSoundCloudAccount.upsert({ where: { ownerId_urn: { ownerId: owner, urn: me.urn } }, update: fields, create: { ...fields, ownerId: owner, urn: me.urn } }),
      ]);
      redirect.searchParams.set("oauth", "connected");
    }
  } catch (error) {
    console.error("SoundCloud connection failed", error instanceof Error ? error.name : "Unknown");
  }
  const response = NextResponse.redirect(redirect);
  response.cookies.set("gm-sc-oauth", "", { maxAge: 0, path: "/auth/soundcloud" });
  return response;
}
