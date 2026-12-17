-- CreateEnum
CREATE TYPE "AgencyIntroStatus" AS ENUM ('NEW', 'CONTACTED', 'CONNECTED', 'CLOSED');

-- CreateTable
CREATE TABLE "AgencyIntro" (
    "id" TEXT NOT NULL,
    "collaborationId" TEXT NOT NULL,
    "status" "AgencyIntroStatus" NOT NULL DEFAULT 'NEW',
    "adminNote" TEXT,
    "handledBy" TEXT,
    "handledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgencyIntro_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgencyIntro_collaborationId_key" ON "AgencyIntro"("collaborationId");

-- CreateIndex
CREATE INDEX "AgencyIntro_status_createdAt_idx" ON "AgencyIntro"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "AgencyIntro" ADD CONSTRAINT "AgencyIntro_collaborationId_fkey" FOREIGN KEY ("collaborationId") REFERENCES "Collaboration"("id") ON DELETE CASCADE ON UPDATE CASCADE;
