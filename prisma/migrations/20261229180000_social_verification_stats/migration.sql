-- YouTube verification keeps the channel's handle and subscriber count on the
-- verification row itself, so they survive a verify done before the profile
-- exists (signup) and can be refreshed later by channel id.
ALTER TABLE "SocialVerification" ADD COLUMN "handle" TEXT;
ALTER TABLE "SocialVerification" ADD COLUMN "followers" INTEGER;
ALTER TABLE "SocialVerification" ADD COLUMN "statsUpdatedAt" TIMESTAMP(3);
