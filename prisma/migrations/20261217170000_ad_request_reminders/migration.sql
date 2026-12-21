-- AlterTable
ALTER TABLE "AdRequest" ADD COLUMN     "channelRemindedAt" TIMESTAMP(3),
ADD COLUMN     "escalatedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "AdRequest_status_createdAt_idx" ON "AdRequest"("status", "createdAt");

