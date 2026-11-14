-- نطاق بيانات المستخدم: منطقة، شركة امتياز، أو فروع محددة
ALTER TABLE "User" ADD COLUMN "dataScope" TEXT NOT NULL DEFAULT 'ALL',
ADD COLUMN "scopeRegionId" UUID,
ADD COLUMN "scopeFranchiseeId" UUID;
