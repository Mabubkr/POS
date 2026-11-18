-- العدّ الأعمى وتصحيح النقد المعدود بعد إغلاق الوردية
ALTER TABLE "Company" ADD COLUMN "blindCashCount" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Shift" ADD COLUMN "countedOriginal" INTEGER;
ALTER TABLE "Shift" ADD COLUMN "countCorrectedAt" TIMESTAMP(3);
ALTER TABLE "Shift" ADD COLUMN "countCorrectedById" UUID;
ALTER TABLE "Shift" ADD COLUMN "countCorrectionReason" TEXT;
