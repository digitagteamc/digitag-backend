-- Moves brand profiles saved from the reverted Aug 2026 Brand module (see
-- 20261001000000_remove_reverted_brand_module_leftovers) into the new BrandProfile table,
-- keeping their approval status, then removes the holding table. The old "location" goes
-- into city when city is empty. Profiles whose user no longer exists, or that clash with a
-- profile already in the new table (same user, email or tag), are skipped.
-- Does nothing where the holding table doesn't exist (dev, fresh databases).
DO $$
BEGIN
  IF to_regclass('public."_LegacyBrandProfile"') IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO "BrandProfile" (
    id, "userId", name, email, "profilePicture", "profilePictureKey", bio, pan, gstin,
    city, state, website, "tagId", "approvalStatus", "rejectionReason", "reviewedAt",
    "createdAt", "updatedAt"
  )
  SELECT l.id, l."userId", l.name, l.email, l."profilePicture", l."profilePictureKey", l.bio,
         l.pan, l.gstin, COALESCE(NULLIF(l.city, ''), l.location), l.state, l.website, l."tagId",
         l."approvalStatus"::"BrandApprovalStatus", l."rejectionReason", l."reviewedAt",
         l."createdAt", l."updatedAt"
  FROM "_LegacyBrandProfile" l
  WHERE EXISTS (SELECT 1 FROM "User" u WHERE u.id = l."userId")
  ON CONFLICT DO NOTHING;

  DROP TABLE "_LegacyBrandProfile";
END $$;
