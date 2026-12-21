-- The first Brand module (Aug 2026) was pushed straight to the production database and
-- reverted from the code on 2026-09-23 ("Revert main to pre-feature/brands state"), but its
-- tables stayed: BrandProfile, BrandRequirement, Celebrity, YoutubeChannel, AdType, three
-- enums, and Collaboration.requirementId (which also replaced the
-- (senderId, receiverId, postId) unique index with a 4-column one).
-- The Brand module that follows (20261002100000 onwards) creates its own BrandProfile,
-- AdType, Celebrity and BrandApprovalStatus, which would fail with "already exists".
--
-- BrandRequirement only ever existed in that reverted module, so it marks a database that
-- still has the leftovers. Anywhere else (dev, fresh databases) this migration does nothing.
-- It refuses to drop anything that holds data: it raises an error before changing anything.
DO $$
DECLARE
  n bigint;
BEGIN
  IF to_regclass('public."BrandRequirement"') IS NULL THEN
    RETURN;
  END IF;

  SELECT (SELECT count(*) FROM "BrandRequirement")
       + (SELECT count(*) FROM "BrandProfile")
       + COALESCE((SELECT count(*) FROM "Celebrity"), 0)
       + COALESCE((SELECT count(*) FROM "YoutubeChannel"), 0)
       + COALESCE((SELECT count(*) FROM "AdType"), 0)
    INTO n;
  IF n > 0 THEN
    RAISE EXCEPTION 'Reverted Brand module tables hold % row(s); move or remove that data first', n;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'Collaboration' AND column_name = 'requirementId') THEN
    EXECUTE 'SELECT count(*) FROM "Collaboration" WHERE "requirementId" IS NOT NULL' INTO n;
    IF n > 0 THEN
      RAISE EXCEPTION '% collaboration(s) still point at a reverted BrandRequirement', n;
    END IF;
  END IF;

  SELECT count(*) INTO n FROM (
    SELECT 1 FROM "Collaboration" GROUP BY "senderId", "receiverId", "postId" HAVING count(*) > 1
  ) d;
  IF n > 0 THEN
    RAISE EXCEPTION '% duplicate (senderId, receiverId, postId) collaboration group(s); resolve before restoring the unique index', n;
  END IF;

  ALTER TABLE "Collaboration" DROP CONSTRAINT IF EXISTS "Collaboration_requirementId_fkey";
  DROP INDEX IF EXISTS "Collaboration_requirementId_idx";
  DROP INDEX IF EXISTS "Collaboration_senderId_receiverId_postId_requirementId_key";
  ALTER TABLE "Collaboration" DROP COLUMN IF EXISTS "requirementId";
  CREATE UNIQUE INDEX IF NOT EXISTS "Collaboration_senderId_receiverId_postId_key"
    ON "Collaboration"("senderId", "receiverId", "postId");

  DROP TABLE IF EXISTS "BrandRequirement";
  DROP TABLE IF EXISTS "BrandProfile";
  DROP TABLE IF EXISTS "Celebrity";
  DROP TABLE IF EXISTS "YoutubeChannel";
  DROP TABLE IF EXISTS "AdType";
  DROP TYPE IF EXISTS "BrandRequirementStatus";
  DROP TYPE IF EXISTS "BrandRequirementTargetType";
  DROP TYPE IF EXISTS "BrandApprovalStatus";
END $$;
