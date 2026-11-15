import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { auth } from "../../../../auth";
import { setting } from "../../../../lib/soundcloud";

export async function GET(request: Request) {
  const session = await auth();
  if (!session?.ownerId) return new Response("Sign in first", { status: 401 });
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
  const response = NextResponse.redirect(target);
  response.cookies.set("gm-sc-oauth", [session.ownerId, state, verifier].join("."), {
    httpOnly: true, secure: new URL(request.url).protocol === "https:", sameSite: "lax", maxAge: 600, path: "/auth/soundcloud",
  });
  return response;
}
