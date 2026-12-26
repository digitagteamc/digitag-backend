-- Smart Match: dismissed matches + daily alert stamp
CREATE TABLE "MatchDismissal" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MatchDismissal_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MatchDismissal_userId_kind_targetId_key" ON "MatchDismissal"("userId", "kind", "targetId");
CREATE INDEX "MatchDismissal_userId_idx" ON "MatchDismissal"("userId");

ALTER TABLE "User" ADD COLUMN "matchesNotifiedAt" TIMESTAMP(3);
