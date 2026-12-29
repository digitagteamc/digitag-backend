-- Optional server override of a festival's Home theme (null = the design built into the app).
ALTER TABLE "AppIconSchedule" ADD COLUMN "theme" JSONB;
