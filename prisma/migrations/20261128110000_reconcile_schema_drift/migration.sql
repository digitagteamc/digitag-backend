-- Reconcile schema drift: schema.prisma has had these since June 2026 (SavedPost
-- in 7689b20, the Message index in 3271d70) but no migration ever created them,
-- so a database built from migrations alone (fresh staging, disaster recovery,
-- CI) lacked them while existing databases got them out of band (db push).
--
-- Every statement is conditional: on a database that already has these objects
-- this migration changes nothing; on one that doesn't, it creates them exactly
-- as `prisma migrate diff` generates them from schema.prisma.

CREATE TABLE IF NOT EXISTS "SavedPost" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SavedPost_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "SavedPost_userId_idx" ON "SavedPost"("userId");
CREATE UNIQUE INDEX IF NOT EXISTS "SavedPost_userId_postId_key" ON "SavedPost"("userId", "postId");
CREATE INDEX IF NOT EXISTS "Message_conversationId_senderId_isRead_idx" ON "Message"("conversationId", "senderId", "isRead");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SavedPost_userId_fkey') THEN
    ALTER TABLE "SavedPost" ADD CONSTRAINT "SavedPost_userId_fkey"
      FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SavedPost_postId_fkey') THEN
    ALTER TABLE "SavedPost" ADD CONSTRAINT "SavedPost_postId_fkey"
      FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
