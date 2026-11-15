import { PrismaClient } from "@prisma/client";

const globalDb = globalThis as typeof globalThis & { growmusiciansDb?: PrismaClient };
export const db = globalDb.growmusiciansDb ?? new PrismaClient();
if (process.env.NODE_ENV !== "production") globalDb.growmusiciansDb = db;
