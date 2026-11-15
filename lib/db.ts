import { PrismaClient } from "@prisma/client";

const globalDb = globalThis as typeof globalThis & { growmusiciansDb?: PrismaClient; growmusiciansSchemaReady?: Promise<void> };
export const db = globalDb.growmusiciansDb ?? new PrismaClient();
if (process.env.NODE_ENV !== "production") globalDb.growmusiciansDb = db;

function superAdminEmail() {
  return process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase() || "bhathiyabub@gmail.com";
}

export async function ensureUserSchema() {
  if (!globalDb.growmusiciansSchemaReady) {
    globalDb.growmusiciansSchemaReady = (async () => {
      await db.$executeRawUnsafe(`
        ALTER TABLE "User"
          ADD COLUMN IF NOT EXISTS "email" TEXT,
          ADD COLUMN IF NOT EXISTS "passwordHash" TEXT,
          ADD COLUMN IF NOT EXISTS "firstName" TEXT,
          ADD COLUMN IF NOT EXISTS "lastName" TEXT,
          ADD COLUMN IF NOT EXISTS "address" TEXT,
          ADD COLUMN IF NOT EXISTS "country" TEXT,
          ADD COLUMN IF NOT EXISTS "marketingEmails" BOOLEAN NOT NULL DEFAULT false,
          ADD COLUMN IF NOT EXISTS "emailVerified" BOOLEAN NOT NULL DEFAULT false,
          ADD COLUMN IF NOT EXISTS "verificationCode" TEXT,
          ADD COLUMN IF NOT EXISTS "verificationExpiresAt" TIMESTAMP(3),
          ADD COLUMN IF NOT EXISTS "isAdmin" BOOLEAN NOT NULL DEFAULT false,
          ADD COLUMN IF NOT EXISTS "suspended" BOOLEAN NOT NULL DEFAULT false
      `);
      await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key" ON "User"("email")`);
      const targetEmail = superAdminEmail();
      await db.$executeRaw`
        UPDATE "User"
        SET "isAdmin" = true, "emailVerified" = true
        WHERE LOWER("email") = ${targetEmail} AND ("isAdmin" = false OR "emailVerified" = false)
      `;
      const adminExists = await db.user.findFirst({ where: { isAdmin: true }, select: { id: true } });
      if (!adminExists) {
        const firstUser = await db.user.findFirst({ select: { id: true } });
        if (firstUser) {
          await db.user.update({
            where: { id: firstUser.id },
            data: { isAdmin: true, emailVerified: true },
          });
        }
      }
    })().catch((error) => {
      globalDb.growmusiciansSchemaReady = undefined;
      throw error;
    });
  }
  return globalDb.growmusiciansSchemaReady;
}

export async function ensureAdminBootstrap(userId?: string) {
  await ensureUserSchema();
  const targetEmail = superAdminEmail();
  await db.$executeRaw`
    UPDATE "User"
    SET "isAdmin" = true, "emailVerified" = true
    WHERE LOWER("email") = ${targetEmail} AND ("isAdmin" = false OR "emailVerified" = false)
  `;
  const existingAdmin = await db.user.findFirst({ where: { isAdmin: true }, select: { id: true } });
  if (!existingAdmin) {
    const candidate = userId
      ? { id: userId }
      : await db.user.findFirst({ select: { id: true } });
    if (candidate) {
      await db.user.updateMany({
        where: { id: candidate.id },
        data: { isAdmin: true, emailVerified: true },
      });
    }
  }
}
