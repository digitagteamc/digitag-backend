-- Apply to Collab: the applicant's quote and sample links on a collaboration.
ALTER TABLE "Collaboration" ADD COLUMN "quoteAmount" INTEGER;
ALTER TABLE "Collaboration" ADD COLUMN "sampleLinks" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Paid Collabs: numeric budget bounds parsed from the free-text budget.
ALTER TABLE "Post" ADD COLUMN "budgetMin" INTEGER;
ALTER TABLE "Post" ADD COLUMN "budgetMax" INTEGER;

-- Backfill from the composer's formats: "₹10,000 - ₹25,000" and "₹5,00,000+".
-- Anything that is not plain digits (or would overflow INTEGER) stays NULL;
-- src/utils/budget.js parses the same formats (plus K / L / Cr) on write.
WITH parts AS (
  SELECT id,
         regexp_split_to_array(trim(budget), '\s*[-–—]\s*') AS a,
         trim(budget) LIKE '%+' AS open_ended
  FROM "Post"
  WHERE budget IS NOT NULL AND budget <> ''
), nums AS (
  SELECT id,
         open_ended,
         regexp_replace(a[1], '[^0-9]', '', 'g') AS lo,
         CASE WHEN array_length(a, 1) >= 2 THEN regexp_replace(a[2], '[^0-9]', '', 'g') END AS hi
  FROM parts
)
UPDATE "Post" p
SET "budgetMin" = CASE WHEN length(n.lo) BETWEEN 1 AND 9 THEN n.lo::INTEGER END,
    "budgetMax" = CASE
                    WHEN n.hi IS NOT NULL AND length(n.hi) BETWEEN 1 AND 9 THEN n.hi::INTEGER
                    WHEN n.hi IS NULL AND NOT n.open_ended AND length(n.lo) BETWEEN 1 AND 9 THEN n.lo::INTEGER
                  END
FROM nums n
WHERE p.id = n.id;

-- Indexes
CREATE INDEX "Collaboration_postId_status_idx" ON "Collaboration"("postId", "status");
CREATE INDEX "Post_role_status_isActive_createdAt_idx" ON "Post"("role", "status", "isActive", "createdAt");
CREATE INDEX "Post_role_status_isActive_budgetMin_idx" ON "Post"("role", "status", "isActive", "budgetMin");
CREATE INDEX "Post_targetRoles_idx" ON "Post" USING GIN ("targetRoles");
