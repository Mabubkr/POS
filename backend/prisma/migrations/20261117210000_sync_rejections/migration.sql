-- ما رفضه الخادم من الأجهزة (للمتابعة وإعادة المعالجة)
CREATE TABLE "SyncRejection" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "refId" UUID NOT NULL,
    "orderNumber" INTEGER,
    "total" INTEGER,
    "reason" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolution" TEXT,
    "resolvedBy" TEXT,
    "note" TEXT,
    CONSTRAINT "SyncRejection_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SyncRejection_kind_refId_key" ON "SyncRejection"("kind", "refId");
CREATE INDEX "SyncRejection_companyId_resolvedAt_idx" ON "SyncRejection"("companyId", "resolvedAt");
