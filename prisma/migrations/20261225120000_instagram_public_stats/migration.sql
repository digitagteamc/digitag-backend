-- Public Instagram stats (engagement rate, average reel views) per verified account.
ALTER TABLE "InstagramVerification" ADD COLUMN "engagementRate" DOUBLE PRECISION;
ALTER TABLE "InstagramVerification" ADD COLUMN "avgReelViews" INTEGER;
ALTER TABLE "InstagramVerification" ADD COLUMN "postsAnalyzed" INTEGER;
ALTER TABLE "InstagramVerification" ADD COLUMN "reelsAnalyzed" INTEGER;
ALTER TABLE "InstagramVerification" ADD COLUMN "statsUpdatedAt" TIMESTAMP(3);
CREATE INDEX "InstagramVerification_status_statsUpdatedAt_idx" ON "InstagramVerification"("status", "statsUpdatedAt");
