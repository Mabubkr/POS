-- مفتاح الهيئة على جهاز الكاشير (معايير الأمان: المفتاح الخاص لا يغادر الجهاز)
ALTER TABLE "Device" ADD COLUMN "zatcaKeyOnDevice" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Device" ADD COLUMN "zatcaDeviceKey" TEXT;
ALTER TABLE "Device" ADD COLUMN "zatcaPendingKey" TEXT;
