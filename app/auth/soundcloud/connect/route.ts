import { createHash, randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "../../../../auth";
import { db, ensureUserSchema } from "../../../../lib/db";
import { setting } from "../../../../lib/soundcloud";
import { soundCloudOAuthCookie } from "../../../../lib/soundcloud-oauth";

export async function GET(request: NextRequest) {
  if (process.env.APP_MODE !== "live") return new Response("SoundCloud sign-in is unavailable in preview mode.", { status: 404 });
  const session = await auth();
  const signingIn = request.nextUrl.searchParams.get("intent") === "signin";
  if (signingIn && session?.ownerId) return NextResponse.redirect(new URL("/", request.url));
  if (!signingIn && !session?.ownerId) return new Response("Sign in first", { status: 401 });
  if (!signingIn && session?.ownerId) {
    await ensureUserSchema();
    const user = await db.user.findUnique({
      where: { id: session.ownerId },
      select: { email: true, emailVerified: true },
    });
    if (!user?.email || !user.emailVerified) {
      return NextResponse.redirect(new URL("/settings?verify=required", setting("AUTH_URL")), {
        headers: { "Cache-Control": "no-store" },
      });
    }
  }

  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const target = new URL("https://secure.soundcloud.com/authorize");
  target.search = new URLSearchParams({
    client_id: setting("SOUNDCLOUD_CLIENT_ID"),
    redirect_uri: setting("SOUNDCLOUD_REDIRECT_URI"),
    response_type: "code",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state,
  }).toString();
  const response = NextResponse.redirect(target, { headers: { "Cache-Control": "no-store" } });
  const { name, options } = soundCloudOAuthCookie(request);
  response.cookies.set(name, [signingIn ? "signin" : "connect", session?.ownerId ?? "", state, verifier].join("."), { ...options, maxAge: 600 });
  return response;
}
