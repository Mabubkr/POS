-- مستندات الهيئة الموقّعة على جهاز الكاشير (ح1-4)
ALTER TABLE "ZatcaDocument" ADD COLUMN "signedOnDevice" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ZatcaDocument" ADD COLUMN "deviceUbl" JSONB;
