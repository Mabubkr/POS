-- م4: تنبيهات سلامة الطلبات (سعر أقل من المنيو، صنف غير موجود، موافقة بلا صلاحية)
CREATE TABLE "OrderFlag" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "userId" UUID,
    "kind" TEXT NOT NULL,
    "amount" INTEGER NOT NULL DEFAULT 0,
    "text" TEXT NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "reviewedById" UUID,
    "reviewNote" TEXT,
    CONSTRAINT "OrderFlag_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OrderFlag_orderId_kind_key" ON "OrderFlag"("orderId", "kind");
CREATE INDEX "OrderFlag_companyId_createdAt_idx" ON "OrderFlag"("companyId", "createdAt");
ALTER TABLE "OrderFlag" ADD CONSTRAINT "OrderFlag_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
