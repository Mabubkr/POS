-- تعدد الدول: دولة الفرع وعملته ومنطقته الزمنية ونسبة ضريبته
ALTER TABLE "Branch" ADD COLUMN "countryCode" TEXT NOT NULL DEFAULT 'SA',
  ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'SAR',
  ADD COLUMN "timezone" TEXT NOT NULL DEFAULT 'Asia/Riyadh',
  ADD COLUMN "taxRateBp" INTEGER;
