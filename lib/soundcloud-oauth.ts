export function soundCloudOAuthCookie(request: Request) {
  const secure = new URL(request.url).protocol === "https:";
  return {
    name: secure ? "__Host-gm-sc-oauth" : "gm-sc-oauth-local",
    options: { httpOnly: true, secure, sameSite: "lax" as const, path: "/" },
  };
}
