-- الأصناف التي يوردها كل مورد
CREATE TABLE "SupplierItem" (
  "supplierId" UUID NOT NULL,
  "itemId" UUID NOT NULL,
  "supplierSku" TEXT,
  "isPreferred" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SupplierItem_pkey" PRIMARY KEY ("supplierId", "itemId")
);
CREATE INDEX "SupplierItem_itemId_idx" ON "SupplierItem"("itemId");
ALTER TABLE "SupplierItem" ADD CONSTRAINT "SupplierItem_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SupplierItem" ADD CONSTRAINT "SupplierItem_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
