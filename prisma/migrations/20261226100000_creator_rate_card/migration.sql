-- Creator rate card (whole rupees, optional)
ALTER TABLE "CreatorProfile" ADD COLUMN "rateReel" INTEGER;
ALTER TABLE "CreatorProfile" ADD COLUMN "rateStory" INTEGER;
ALTER TABLE "CreatorProfile" ADD COLUMN "ratePost" INTEGER;
ALTER TABLE "CreatorProfile" ADD COLUMN "rateYoutubeVideo" INTEGER;
