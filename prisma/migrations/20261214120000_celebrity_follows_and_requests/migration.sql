-- CreateEnum
CREATE TYPE "CelebrityRequestKind" AS ENUM ('COLLAB', 'MESSAGE');

-- CreateEnum
CREATE TYPE "CelebrityRequestStatus" AS ENUM ('PENDING', 'CONTACTED', 'ACCEPTED', 'DECLINED', 'CANCELLED');

-- CreateTable
CREATE TABLE "CelebrityFollow" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "celebrityId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CelebrityFollow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CelebrityRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "celebrityId" TEXT NOT NULL,
    "kind" "CelebrityRequestKind" NOT NULL DEFAULT 'COLLAB',
    "status" "CelebrityRequestStatus" NOT NULL DEFAULT 'PENDING',
    "message" TEXT NOT NULL,
    "campaignName" TEXT,
    "budget" DECIMAL(14,2),
    "adminNote" TEXT,
    "respondedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CelebrityRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CelebrityFollow_celebrityId_idx" ON "CelebrityFollow"("celebrityId");

-- CreateIndex
CREATE UNIQUE INDEX "CelebrityFollow_userId_celebrityId_key" ON "CelebrityFollow"("userId", "celebrityId");

-- CreateIndex
CREATE INDEX "CelebrityRequest_userId_createdAt_idx" ON "CelebrityRequest"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "CelebrityRequest_celebrityId_status_createdAt_idx" ON "CelebrityRequest"("celebrityId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "CelebrityRequest_status_createdAt_idx" ON "CelebrityRequest"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "CelebrityFollow" ADD CONSTRAINT "CelebrityFollow_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CelebrityFollow" ADD CONSTRAINT "CelebrityFollow_celebrityId_fkey" FOREIGN KEY ("celebrityId") REFERENCES "Celebrity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CelebrityRequest" ADD CONSTRAINT "CelebrityRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CelebrityRequest" ADD CONSTRAINT "CelebrityRequest_celebrityId_fkey" FOREIGN KEY ("celebrityId") REFERENCES "Celebrity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

