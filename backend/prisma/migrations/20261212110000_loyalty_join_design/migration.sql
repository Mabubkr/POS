-- تصميم صفحة انضمام العملاء
ALTER TABLE "Company" ADD COLUMN "loyaltyColor" TEXT;
ALTER TABLE "Company" ADD COLUMN "loyaltyDark" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Company" ADD COLUMN "loyaltyCoverUrl" TEXT;
ALTER TABLE "Company" ADD COLUMN "loyaltyTitle" TEXT;
ALTER TABLE "Company" ADD COLUMN "loyaltySubtitle" TEXT;
ALTER TABLE "Company" ADD COLUMN "loyaltyPerks" TEXT;
