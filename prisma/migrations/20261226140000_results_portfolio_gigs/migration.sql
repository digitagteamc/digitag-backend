-- Instagram portfolio (top reels) on verified accounts
ALTER TABLE "InstagramVerification" ADD COLUMN "topMedia" JSONB;
ALTER TABLE "InstagramVerification" ADD COLUMN "mediaUpdatedAt" TIMESTAMP(3);

-- Campaign results tracked from the delivered Instagram link
ALTER TABLE "Collaboration" ADD COLUMN "contentMediaId" TEXT;
ALTER TABLE "Collaboration" ADD COLUMN "resultStatus" TEXT;
ALTER TABLE "Collaboration" ADD COLUMN "resultViews" INTEGER;
ALTER TABLE "Collaboration" ADD COLUMN "resultLikes" INTEGER;
ALTER TABLE "Collaboration" ADD COLUMN "resultComments" INTEGER;
ALTER TABLE "Collaboration" ADD COLUMN "resultHistory" JSONB;
ALTER TABLE "Collaboration" ADD COLUMN "resultCheckedAt" TIMESTAMP(3);
ALTER TABLE "Collaboration" ADD COLUMN "resultNotifiedAt" TIMESTAMP(3);
CREATE INDEX "Collaboration_resultStatus_resultCheckedAt_idx" ON "Collaboration"("resultStatus", "resultCheckedAt");

-- Gigs: creator → freelancer one-task posts
ALTER TABLE "Post" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'POST';
ALTER TABLE "Post" ADD COLUMN "gigSkill" TEXT;
ALTER TABLE "Post" ADD COLUMN "deadline" TIMESTAMP(3);
ALTER TABLE "Post" ADD COLUMN "remoteOk" BOOLEAN NOT NULL DEFAULT true;
CREATE INDEX "Post_kind_status_isActive_createdAt_idx" ON "Post"("kind", "status", "isActive", "createdAt");
