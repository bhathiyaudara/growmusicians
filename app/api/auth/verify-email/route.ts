import { NextRequest, NextResponse } from "next/server";
import { db, ensureUserSchema } from "../../../../lib/db";

export async function GET(request: NextRequest) {
  const redirect = new URL("/", process.env.AUTH_URL || request.url);
  const email = request.nextUrl.searchParams.get("email")?.trim().toLowerCase() ?? "";
  const code = request.nextUrl.searchParams.get("code")?.trim() ?? "";

  if (!email || !/^\d{6}$/.test(code)) {
    redirect.pathname = "/settings";
    redirect.searchParams.set("verified", "invalid");
    return NextResponse.redirect(redirect, { headers: { "Cache-Control": "no-store" } });
  }

  try {
    await ensureUserSchema();
    const user = await db.user.findUnique({
      where: { email },
      select: { id: true, verificationCode: true, verificationExpiresAt: true },
    });
    if (
      !user ||
      !user.verificationCode ||
      user.verificationCode !== code ||
      !user.verificationExpiresAt ||
      user.verificationExpiresAt.getTime() <= Date.now()
    ) {
      redirect.pathname = "/settings";
      redirect.searchParams.set("verified", "invalid");
      return NextResponse.redirect(redirect, { headers: { "Cache-Control": "no-store" } });
    }

    await db.user.update({
      where: { id: user.id },
      data: {
        emailVerified: true,
        verificationCode: null,
        verificationExpiresAt: null,
      },
    });
    redirect.pathname = "/schedule";
    redirect.searchParams.set("verified", "1");
    return NextResponse.redirect(redirect, { headers: { "Cache-Control": "no-store" } });
  } catch {
    redirect.pathname = "/settings";
    redirect.searchParams.set("verified", "invalid");
    return NextResponse.redirect(redirect, { headers: { "Cache-Control": "no-store" } });
  }
}
