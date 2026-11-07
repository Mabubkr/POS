-- AlterTable
ALTER TABLE "InventoryItem" ADD COLUMN     "categoryId" UUID;

-- AlterTable
ALTER TABLE "StockDocument" ADD COLUMN     "parentId" UUID,
ADD COLUMN     "plannedQty" DECIMAL(18,4),
ADD COLUMN     "standardCost" INTEGER;

-- AlterTable
ALTER TABLE "StockDocumentLine" ADD COLUMN     "standardQty" DECIMAL(18,4);

-- CreateTable
CREATE TABLE "InventoryCategory" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryCategory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InventoryCategory_companyId_name_key" ON "InventoryCategory"("companyId", "name");

-- AddForeignKey
ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "InventoryCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryCategory" ADD CONSTRAINT "InventoryCategory_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
