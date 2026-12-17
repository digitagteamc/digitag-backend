-- AlterTable
ALTER TABLE "User" ADD COLUMN     "mediaKitPublic" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Collaboration" ADD COLUMN     "ownerRemindedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "CampaignInvite" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "inviterId" TEXT NOT NULL,
    "inviteeId" TEXT NOT NULL,
    "remindedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampaignInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CollabReview" (
    "id" TEXT NOT NULL,
    "collaborationId" TEXT NOT NULL,
    "reviewerId" TEXT NOT NULL,
    "revieweeId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "isHidden" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CollabReview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CampaignInvite_inviteeId_createdAt_idx" ON "CampaignInvite"("inviteeId", "createdAt");

-- CreateIndex
CREATE INDEX "CampaignInvite_inviterId_createdAt_idx" ON "CampaignInvite"("inviterId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignInvite_postId_inviteeId_key" ON "CampaignInvite"("postId", "inviteeId");

-- CreateIndex
CREATE INDEX "CollabReview_revieweeId_isHidden_idx" ON "CollabReview"("revieweeId", "isHidden");

-- CreateIndex
CREATE UNIQUE INDEX "CollabReview_collaborationId_reviewerId_key" ON "CollabReview"("collaborationId", "reviewerId");

-- AddForeignKey
ALTER TABLE "CampaignInvite" ADD CONSTRAINT "CampaignInvite_postId_fkey" FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollabReview" ADD CONSTRAINT "CollabReview_collaborationId_fkey" FOREIGN KEY ("collaborationId") REFERENCES "Collaboration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

