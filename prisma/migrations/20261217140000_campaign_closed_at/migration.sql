-- Campaigns: when the post last moved to CLOSED (drives the 7-day pending-applicant cleanup).
ALTER TABLE "Post" ADD COLUMN "closedAt" TIMESTAMP(3);
