-- Accounts created on the website checkout (role + contact details; no app profile).
-- CreateTable
CREATE TABLE "WebSignup" (
    "userId" TEXT NOT NULL,
    "role" "UserRole" NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "companyName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebSignup_pkey" PRIMARY KEY ("userId")
);

-- AddForeignKey
ALTER TABLE "WebSignup" ADD CONSTRAINT "WebSignup_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
