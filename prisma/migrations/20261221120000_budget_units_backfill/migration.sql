-- Re-derive budgetMin / budgetMax for posts whose free-text budget uses a unit
-- ("5k", "800-2k", "1.5L", "2 cr"). The first backfill (20261128120000) only kept
-- digits, so "5k" became 5 and "800-2k" became 800..2. Same rules as
-- src/utils/budget.js: k = 1,000, L / lakh = 1,00,000, cr / crore = 1,00,00,000;
-- "a - b" / "a to b" is a range; a trailing "+" has no ceiling. Rows without a unit
-- were already parsed correctly and are left alone.
WITH src AS (
  SELECT id,
         trim(budget) AS t,
         regexp_split_to_array(trim(budget), '\s*[-–—]\s*|\s+to\s+', 'i') AS a
  FROM "Post"
  WHERE budget ~* '[0-9]\s*(k|l|cr)'
), m AS (
  SELECT id, t, a,
         regexp_match(replace(lower(a[1]), ',', ''), '([0-9]+(\.[0-9]+)?)\s*(k|lakhs|lakh|l|crore|cr)?') AS lo,
         CASE WHEN array_length(a, 1) >= 2
              THEN regexp_match(replace(lower(a[2]), ',', ''), '([0-9]+(\.[0-9]+)?)\s*(k|lakhs|lakh|l|crore|cr)?') END AS hi
  FROM src
), v AS (
  SELECT id, t, array_length(a, 1) >= 2 AS is_range,
         round(lo[1]::numeric * CASE left(lo[3], 1) WHEN 'k' THEN 1000 WHEN 'l' THEN 100000 WHEN 'c' THEN 10000000 ELSE 1 END) AS lo_v,
         round(hi[1]::numeric * CASE left(hi[3], 1) WHEN 'k' THEN 1000 WHEN 'l' THEN 100000 WHEN 'c' THEN 10000000 ELSE 1 END) AS hi_v
  FROM m
), ok AS (
  SELECT id, t, is_range,
         CASE WHEN lo_v > 0 AND lo_v <= 2147483647 THEN lo_v::INTEGER END AS lo_i,
         CASE WHEN hi_v > 0 AND hi_v <= 2147483647 THEN hi_v::INTEGER END AS hi_i
  FROM v
)
UPDATE "Post" p
SET "budgetMin" = ok.lo_i,
    "budgetMax" = CASE WHEN ok.is_range THEN ok.hi_i
                       WHEN ok.t LIKE '%+' THEN NULL
                       ELSE ok.lo_i END
FROM ok
WHERE p.id = ok.id;
