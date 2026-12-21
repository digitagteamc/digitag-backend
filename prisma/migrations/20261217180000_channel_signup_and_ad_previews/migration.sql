-- CreateEnum
CREATE TYPE "ChannelApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "MediaChannel" ADD COLUMN     "approvalStatus" "ChannelApprovalStatus" NOT NULL DEFAULT 'APPROVED',
ADD COLUMN     "rejectionReason" TEXT,
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "selfSignup" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "AdType" ADD COLUMN     "previewPosterUrl" TEXT,
ADD COLUMN     "previewVideoKey" TEXT,
ADD COLUMN     "previewVideoUrl" TEXT;

-- CreateIndex
CREATE INDEX "MediaChannel_approvalStatus_createdAt_idx" ON "MediaChannel"("approvalStatus", "createdAt");

