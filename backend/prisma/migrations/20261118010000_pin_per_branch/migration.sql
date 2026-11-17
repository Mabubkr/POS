-- م2: رمز الكاشير بمفتاح لكل فرع (PBKDF2 بملح الفرع) بدل SHA-256 بلا ملح
ALTER TABLE "Branch" ADD COLUMN "pinSalt" TEXT NOT NULL DEFAULT md5(random()::text || clock_timestamp()::text);
ALTER TABLE "User" ADD COLUMN "pinSealed" TEXT;
ALTER TABLE "UserBranch" ADD COLUMN "pinKey" TEXT;
CREATE INDEX "UserBranch_branchId_pinKey_idx" ON "UserBranch"("branchId", "pinKey");
