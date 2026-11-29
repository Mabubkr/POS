-- طلبات التحقق من وصول مبيعات الفروع حتى تاريخ
CREATE TABLE "SyncCheck" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "untilDate" DATE NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastRunAt" TIMESTAMP(3),
    "doneAt" TIMESTAMP(3),
    CONSTRAINT "SyncCheck_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SyncCheck_companyId_createdAt_idx" ON "SyncCheck"("companyId", "createdAt");

CREATE TABLE "SyncCheckBranch" (
    "id" UUID NOT NULL,
    "checkId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "devices" JSONB NOT NULL,
    "orders" INTEGER NOT NULL DEFAULT 0,
    "net" INTEGER NOT NULL DEFAULT 0,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "SyncCheckBranch_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SyncCheckBranch_checkId_branchId_key" ON "SyncCheckBranch"("checkId", "branchId");
ALTER TABLE "SyncCheckBranch" ADD CONSTRAINT "SyncCheckBranch_checkId_fkey" FOREIGN KEY ("checkId") REFERENCES "SyncCheck"("id") ON DELETE CASCADE ON UPDATE CASCADE;
