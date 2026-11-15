ALTER TYPE "ActionKind" ADD VALUE 'Like';
ALTER TYPE "ActionKind" ADD VALUE 'Comment';
ALTER TYPE "ActionKind" ADD VALUE 'Follow';

ALTER TABLE "ScheduledAction"
  ADD COLUMN "targetUrn" TEXT,
  ADD COLUMN "comment" TEXT,
  ADD COLUMN "removeDuplicates" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "ScheduledAction_accountId_trackUrn_kind_status_idx"
  ON "ScheduledAction"("accountId", "trackUrn", "kind", "status");
