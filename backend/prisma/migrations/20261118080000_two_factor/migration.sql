-- التحقق الثنائي (TOTP) لمستخدمي اللوحة وفريق المنصة، وسياسة المنشأة
ALTER TABLE "User" ADD COLUMN "totpSecret" TEXT,
  ADD COLUMN "totpPending" TEXT,
  ADD COLUMN "totpEnabledAt" TIMESTAMP(3),
  ADD COLUMN "totpLastStep" INTEGER,
  ADD COLUMN "totpRecovery" TEXT[] DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "PlatformAdmin" ADD COLUMN "totpSecret" TEXT,
  ADD COLUMN "totpPending" TEXT,
  ADD COLUMN "totpEnabledAt" TIMESTAMP(3),
  ADD COLUMN "totpLastStep" INTEGER,
  ADD COLUMN "totpRecovery" TEXT[] DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "Company" ADD COLUMN "twoFactorPolicy" TEXT NOT NULL DEFAULT 'OFF';
