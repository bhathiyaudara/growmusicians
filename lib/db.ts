import { PrismaClient } from "@prisma/client";

const globalDb = globalThis as typeof globalThis & { growmusiciansDb?: PrismaClient; growmusiciansSchemaReady?: Promise<void> };
export const db = globalDb.growmusiciansDb ?? new PrismaClient();
if (process.env.NODE_ENV !== "production") globalDb.growmusiciansDb = db;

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
          ADD COLUMN IF NOT EXISTS "verificationExpiresAt" TIMESTAMP(3)
      `);
      await db.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key" ON "User"("email")`);
    })().catch((error) => {
      globalDb.growmusiciansSchemaReady = undefined;
      throw error;
    });
  }
  return globalDb.growmusiciansSchemaReady;
}
