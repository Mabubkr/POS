-- مجموعات الخامات على مستويين: الفرعية تشير لمجموعة رئيسية
ALTER TABLE "InventoryCategory" ADD COLUMN "parentId" UUID;
ALTER TABLE "InventoryCategory" ADD CONSTRAINT "InventoryCategory_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "InventoryCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "InventoryCategory_parentId_idx" ON "InventoryCategory"("parentId");
