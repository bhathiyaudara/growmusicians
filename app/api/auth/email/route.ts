import { randomBytes } from "node:crypto";
import { z } from "zod";
import { signInWithSoundCloud } from "../../../../auth";
import { db, ensureAdminBootstrap, ensureUserSchema } from "../../../../lib/db";
import { generateVerificationCode, sendVerificationEmail } from "../../../../lib/email";
import { hashPassword, verifyPassword } from "../../../../lib/password";
import { setting } from "../../../../lib/soundcloud";

const schema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("signin"),
    email: z.email().max(200),
    password: z.string().min(8).max(200),
  }),
  z.object({
    mode: z.literal("signup"),
    email: z.email().max(200),
    password: z.string().min(8).max(200),
    firstName: z.string().trim().max(100).optional(),
    lastName: z.string().trim().max(100).optional(),
  }),
]);

const fail = (error: string, status = 400) => Response.json({ error }, { status });

export async function POST(request: Request) {
  if (process.env.APP_MODE !== "live") return fail("Email sign-in is only needed in live mode.", 404);
  if (request.headers.get("origin") !== new URL(setting("AUTH_URL")).origin) return fail("Origin rejected.", 403);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail("Enter a valid email address and a password of at least 8 characters.");
  const payload = parsed.data;
  const email = payload.email.trim().toLowerCase();

  try {
    await ensureUserSchema();
    if (payload.mode === "signin") {
      const user = await db.user.findUnique({ where: { email } });
      if (!user?.passwordHash || !verifyPassword(payload.password, user.passwordHash)) {
        return fail("Invalid email or password.", 401);
      }
      if (user.suspended) {
        return fail("Your account has been suspended.", 403);
      }
      await ensureAdminBootstrap(user.id);
      await signInWithSoundCloud(user.id, user.firstName || user.email || "User");
      return Response.json({ ok: true });
    }

    const existing = await db.user.findUnique({ where: { email }, select: { id: true } });
    if (existing) return fail("An account with this email already exists. Sign in instead.", 409);
    const id = `user:${randomBytes(12).toString("base64url")}`;
    const { code, expiresAt } = generateVerificationCode();
    const user = await db.user.create({
      data: {
        id,
        email,
        passwordHash: hashPassword(payload.password),
        firstName: payload.firstName || null,
        lastName: payload.lastName || null,
        country: "Sri Lanka",
        emailVerified: false,
        verificationCode: code,
        verificationExpiresAt: expiresAt,
      },
    });
    await sendVerificationEmail({ to: email, code, origin: new URL(setting("AUTH_URL")).origin });
    await ensureAdminBootstrap(user.id);
    await signInWithSoundCloud(user.id, user.firstName || user.email || "User");
    return Response.json({ ok: true });
  } catch {
    return fail("Could not complete email authentication. Please try again.", 500);
  }
}
