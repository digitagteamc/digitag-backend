-- Campaign responses: save for later, daily digest marker, decline note.
-- AlterTable
ALTER TABLE "Collaboration" ADD COLUMN     "ownerDigestedAt" TIMESTAMP(3),
ADD COLUMN     "ownerSavedAt" TIMESTAMP(3),
ADD COLUMN     "responseNote" TEXT;

