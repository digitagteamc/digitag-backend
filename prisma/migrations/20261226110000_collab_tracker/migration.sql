-- Collab tracker: content delivered (optional link) + one-shot reminder stamps
ALTER TABLE "Collaboration" ADD COLUMN "contentSubmittedAt" TIMESTAMP(3);
ALTER TABLE "Collaboration" ADD COLUMN "contentLink" TEXT;
ALTER TABLE "Collaboration" ADD COLUMN "contentRemindedAt" TIMESTAMP(3);
ALTER TABLE "Collaboration" ADD COLUMN "completeRemindedAt" TIMESTAMP(3);
