-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "ActionKind" AS ENUM ('Repost', 'Unrepost');

-- CreateEnum
CREATE TYPE "ActionStatus" AS ENUM ('Planned', 'Running', 'Completed', 'Cancelled', 'Skipped', 'Failed');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConnectedSoundCloudAccount" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "urn" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "followers" INTEGER NOT NULL,
    "avatar" TEXT,
    "access" TEXT,
    "refresh" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConnectedSoundCloudAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutoTemplate" (
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "accountGap" INTEGER NOT NULL,
    "trackGap" INTEGER NOT NULL,
    "removeAfter" INTEGER NOT NULL,

    CONSTRAINT "AutoTemplate_pkey" PRIMARY KEY ("ownerId","name")
);

-- CreateTable
CREATE TABLE "ScheduledAction" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "parentId" TEXT,
    "trackUrn" TEXT NOT NULL,
    "track" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "kind" "ActionKind" NOT NULL,
    "status" "ActionStatus" NOT NULL DEFAULT 'Planned',
    "at" TIMESTAMP(3) NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "startedAt" TIMESTAMP(3),
    "executedAt" TIMESTAMP(3),
    "error" TEXT,
    "triedAt" TIMESTAMP(3),
    "removeAfter" INTEGER,

    CONSTRAINT "ScheduledAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiWindow" (
    "key" TEXT NOT NULL,
    "used" INTEGER NOT NULL,
    "resetsAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApiWindow_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "ConnectedSoundCloudAccount_ownerId_urn_key" ON "ConnectedSoundCloudAccount"("ownerId", "urn");

-- CreateIndex
CREATE INDEX "ScheduledAction_status_dueAt_idx" ON "ScheduledAction"("status", "dueAt");

-- CreateIndex
CREATE INDEX "ScheduledAction_triedAt_idx" ON "ScheduledAction"("triedAt");

-- CreateIndex
CREATE INDEX "ScheduledAction_accountId_triedAt_idx" ON "ScheduledAction"("accountId", "triedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ScheduledAction_accountId_trackUrn_kind_at_key" ON "ScheduledAction"("accountId", "trackUrn", "kind", "at");

-- AddForeignKey
ALTER TABLE "ConnectedSoundCloudAccount" ADD CONSTRAINT "ConnectedSoundCloudAccount_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutoTemplate" ADD CONSTRAINT "AutoTemplate_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledAction" ADD CONSTRAINT "ScheduledAction_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "ConnectedSoundCloudAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledAction" ADD CONSTRAINT "ScheduledAction_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "ScheduledAction"("id") ON DELETE SET NULL ON UPDATE CASCADE;
