-- رابط التسجيل العام للولاء وموافقة العميل على العروض
ALTER TABLE "Company" ADD COLUMN "loyaltyJoinCode" TEXT DEFAULT substr(md5((random())::text || (clock_timestamp())::text), 1, 10);
UPDATE "Company" SET "loyaltyJoinCode" = substr(md5((random())::text || id::text || (clock_timestamp())::text), 1, 10) WHERE "loyaltyJoinCode" IS NULL;
CREATE UNIQUE INDEX "Company_loyaltyJoinCode_key" ON "Company"("loyaltyJoinCode");

ALTER TABLE "Customer" ADD COLUMN "marketingConsent" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Customer" ADD COLUMN "marketingConsentAt" TIMESTAMP(3);
ALTER TABLE "Customer" ADD COLUMN "joinedVia" TEXT;
