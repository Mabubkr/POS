-- برنامج الولاء: إعدادات المنشأة ودفتر النقاط
ALTER TABLE "Company" ADD COLUMN "loyaltyEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Company" ADD COLUMN "loyaltyEarnPerSar" INTEGER NOT NULL DEFAULT 1;

CREATE TABLE "LoyaltyEntry" (
  "id" UUID NOT NULL,
  "companyId" UUID NOT NULL,
  "customerId" UUID NOT NULL,
  "orderId" UUID,
  "relatedOrderId" UUID,
  "kind" TEXT NOT NULL,
  "points" INTEGER NOT NULL,
  "note" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LoyaltyEntry_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LoyaltyEntry_orderId_kind_key" ON "LoyaltyEntry"("orderId", "kind");
CREATE INDEX "LoyaltyEntry_companyId_customerId_createdAt_idx" ON "LoyaltyEntry"("companyId", "customerId", "createdAt");
CREATE INDEX "LoyaltyEntry_relatedOrderId_idx" ON "LoyaltyEntry"("relatedOrderId");
ALTER TABLE "LoyaltyEntry" ADD CONSTRAINT "LoyaltyEntry_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
