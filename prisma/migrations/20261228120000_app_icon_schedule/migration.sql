-- Festival app icon schedule
CREATE TABLE "AppIconSchedule" (
    "id" TEXT NOT NULL,
    "iconKey" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppIconSchedule_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AppIconSchedule_isActive_endsAt_idx" ON "AppIconSchedule"("isActive", "endsAt");

-- 2027 calendar. Times are IST midnight to midnight, stored in UTC.
-- Moon-dependent dates (Eid) are estimates: adjust them from the admin API.
INSERT INTO "AppIconSchedule" ("id", "iconKey", "label", "startsAt", "endsAt", "updatedAt") VALUES
(gen_random_uuid()::text, 'newyear', 'New Year 2027', '2026-12-30 18:30:00', '2027-01-02 18:30:00', CURRENT_TIMESTAMP),
(gen_random_uuid()::text, 'sankranti', 'Sankranti', '2027-01-12 18:30:00', '2027-01-16 18:30:00', CURRENT_TIMESTAMP),
(gen_random_uuid()::text, 'republicday', 'Republic Day', '2027-01-24 18:30:00', '2027-01-26 18:30:00', CURRENT_TIMESTAMP),
(gen_random_uuid()::text, 'eid', 'Eid ul-Fitr', '2027-03-08 18:30:00', '2027-03-11 18:30:00', CURRENT_TIMESTAMP),
(gen_random_uuid()::text, 'holi', 'Holi', '2027-03-20 18:30:00', '2027-03-23 18:30:00', CURRENT_TIMESTAMP),
(gen_random_uuid()::text, 'ugadi', 'Ugadi', '2027-04-05 18:30:00', '2027-04-07 18:30:00', CURRENT_TIMESTAMP),
(gen_random_uuid()::text, 'independenceday', 'Independence Day', '2027-08-13 18:30:00', '2027-08-15 18:30:00', CURRENT_TIMESTAMP),
(gen_random_uuid()::text, 'ganeshchaturthi', 'Ganesh Chaturthi', '2027-09-02 18:30:00', '2027-09-05 18:30:00', CURRENT_TIMESTAMP),
(gen_random_uuid()::text, 'dussehra', 'Dussehra', '2027-10-06 18:30:00', '2027-10-10 18:30:00', CURRENT_TIMESTAMP),
(gen_random_uuid()::text, 'diwali', 'Diwali', '2027-10-26 18:30:00', '2027-10-30 18:30:00', CURRENT_TIMESTAMP),
(gen_random_uuid()::text, 'christmas', 'Christmas', '2027-12-22 18:30:00', '2027-12-26 18:30:00', CURRENT_TIMESTAMP),
(gen_random_uuid()::text, 'newyear', 'New Year 2028', '2027-12-30 18:30:00', '2028-01-02 18:30:00', CURRENT_TIMESTAMP);
