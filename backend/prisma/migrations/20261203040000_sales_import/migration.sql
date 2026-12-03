-- استيراد المبيعات التاريخية من النظام السابق
ALTER TABLE "Order" ADD COLUMN "importedFrom" TEXT, ADD COLUMN "importRef" TEXT;
CREATE UNIQUE INDEX "Order_branchId_importRef_key" ON "Order"("branchId", "importRef");
