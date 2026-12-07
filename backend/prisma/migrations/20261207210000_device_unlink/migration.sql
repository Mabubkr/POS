-- فك ارتباط الجهاز من لوحة التحكم برمز يظهر على الكاشير
ALTER TABLE "Device" ADD COLUMN "unlinkRequestedAt" TIMESTAMP(3);
ALTER TABLE "Device" ADD COLUMN "unlinkRequestedBy" TEXT;
ALTER TABLE "Device" ADD COLUMN "unlinkCodeHash" TEXT;
ALTER TABLE "Device" ADD COLUMN "unlinkCodeAt" TIMESTAMP(3);
ALTER TABLE "Device" ADD COLUMN "unlinkAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Device" ADD COLUMN "unlinkedAt" TIMESTAMP(3);
