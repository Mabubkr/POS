-- سعر الاستلام في الفرع لأسطر أوامر الشراء، مع حالة اعتماده
ALTER TABLE "PurchaseOrderLine" ADD COLUMN "receivedUnitPrice" DECIMAL(24,6);
ALTER TABLE "PurchaseOrderLine" ADD COLUMN "priceStatus" TEXT;
ALTER TABLE "PurchaseOrderLine" ADD COLUMN "priceReason" TEXT;
ALTER TABLE "PurchaseOrderLine" ADD COLUMN "priceDecidedAt" TIMESTAMP(3);
ALTER TABLE "PurchaseOrderLine" ADD COLUMN "priceDecidedById" UUID;
ALTER TABLE "PurchaseOrderLine" ADD COLUMN "priceDecisionNote" TEXT;
