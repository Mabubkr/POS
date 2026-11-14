-- أنواع الأصناف وأكوادها، المقاسات، ووحدات التخزين

ALTER TYPE "InventoryItemType" ADD VALUE 'PACKAGING';
ALTER TYPE "InventoryItemType" ADD VALUE 'RESALE';

ALTER TABLE "InventoryItem" ADD COLUMN "storageUnit" TEXT,
ADD COLUMN "storageFactor" DECIMAL(18,4) NOT NULL DEFAULT 1,
ADD COLUMN "sapCode" TEXT;

ALTER TABLE "Product" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'FG',
ADD COLUMN "shortName" TEXT,
ADD COLUMN "sapCode" TEXT,
ADD COLUMN "stockItemId" UUID,
ADD COLUMN "parentId" UUID,
ADD COLUMN "sizeName" TEXT,
ADD COLUMN "sizeCode" TEXT;
CREATE INDEX "Product_parentId_idx" ON "Product"("parentId");
ALTER TABLE "Product" ADD CONSTRAINT "Product_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Product" ADD CONSTRAINT "Product_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "InventoryItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Modifier" ADD COLUMN "sku" TEXT;

-- أكواد للأصناف القائمة بلا كود (الكود ثابت بعد ذلك ولا يتغير)
WITH n AS (
  SELECT id, (CASE WHEN type = 'PREPARED' THEN 'SF-' ELSE 'RM-' END)
    || lpad(row_number() OVER (PARTITION BY "companyId", type ORDER BY "createdAt", name)::text, 4, '0') AS code
  FROM "InventoryItem" WHERE sku IS NULL
)
UPDATE "InventoryItem" i SET sku = n.code FROM n
WHERE i.id = n.id AND NOT EXISTS (SELECT 1 FROM "InventoryItem" x WHERE x."companyId" = i."companyId" AND x.sku = n.code);

WITH n AS (
  SELECT id, 'FG-' || lpad(row_number() OVER (PARTITION BY "companyId" ORDER BY "sortOrder", name)::text, 4, '0') AS code
  FROM "Product" WHERE sku IS NULL
)
UPDATE "Product" p SET sku = n.code FROM n
WHERE p.id = n.id AND NOT EXISTS (SELECT 1 FROM "Product" x WHERE x."companyId" = p."companyId" AND x.sku = n.code);

WITH n AS (
  SELECT m.id, 'MD-' || lpad(row_number() OVER (PARTITION BY g."companyId" ORDER BY g.name, m.name)::text, 4, '0') AS code
  FROM "Modifier" m JOIN "ModifierGroup" g ON g.id = m."groupId" WHERE m.sku IS NULL
)
UPDATE "Modifier" m SET sku = n.code FROM n WHERE m.id = n.id;

-- عدّاد كل بادئة يبدأ بعد أعلى رقم مستخدم
INSERT INTO "DocSequence" ("companyId", "docType", "next")
SELECT "companyId", 'CODE:' || substr(sku, 1, 2), MAX(substring(sku FROM '^[A-Z]{2}-(\d+)')::int) + 1
FROM (
  SELECT "companyId", sku FROM "InventoryItem" WHERE sku ~ '^[A-Z]{2}-\d+$'
  UNION ALL SELECT "companyId", sku FROM "Product" WHERE sku ~ '^[A-Z]{2}-\d+$'
  UNION ALL SELECT g."companyId", m.sku FROM "Modifier" m JOIN "ModifierGroup" g ON g.id = m."groupId" WHERE m.sku ~ '^[A-Z]{2}-\d+$'
) c
GROUP BY "companyId", substr(sku, 1, 2)
ON CONFLICT ("companyId", "docType") DO UPDATE SET "next" = GREATEST("DocSequence"."next", EXCLUDED."next");
