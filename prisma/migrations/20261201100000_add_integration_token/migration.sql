-- Self-renewing third-party tokens (Instagram verification token).
-- CreateTable
CREATE TABLE "IntegrationToken" (
    "key" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "envFingerprint" TEXT,
    "expiresAt" TIMESTAMP(3),
    "refreshedAt" TIMESTAMP(3),
    "checkedAt" TIMESTAMP(3),
    "healthy" BOOLEAN NOT NULL DEFAULT true,
    "lastError" TEXT,
    "accountUsername" TEXT,
    "alertedAt" TIMESTAMP(3),
    "jobLeaseUntil" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntegrationToken_pkey" PRIMARY KEY ("key")
);
