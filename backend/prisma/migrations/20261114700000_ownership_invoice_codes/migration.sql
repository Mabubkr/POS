-- سجل ملكية الفروع
CREATE TABLE "BranchOwnership" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "ownership" TEXT NOT NULL,
    "franchiseeId" UUID,
    "fromDate" DATE NOT NULL,
    "toDate" DATE,
    "approvalRef" TEXT,
    "notes" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BranchOwnership_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "BranchOwnership_branchId_fromDate_idx" ON "BranchOwnership"("branchId", "fromDate");
CREATE INDEX "BranchOwnership_companyId_franchiseeId_idx" ON "BranchOwnership"("companyId", "franchiseeId");
ALTER TABLE "BranchOwnership" ADD CONSTRAINT "BranchOwnership_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BranchOwnership" ADD CONSTRAINT "BranchOwnership_franchiseeId_fkey" FOREIGN KEY ("franchiseeId") REFERENCES "Franchisee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- الملكية الحالية لكل فرع موجود تُعتبر من البداية
INSERT INTO "BranchOwnership" ("id", "companyId", "branchId", "ownership", "franchiseeId", "fromDate")
SELECT gen_random_uuid(), "companyId", "id", "ownership", "franchiseeId", DATE '2000-01-01' FROM "Branch";

-- رقم الفاتورة
ALTER TABLE "Company" ADD COLUMN "invoiceNumberFormat" TEXT NOT NULL DEFAULT '{BRANCH}-{DEVICE}-{SEQ}';
ALTER TABLE "Device" ADD COLUMN "number" INTEGER;
UPDATE "Device" d SET "number" = n.rn FROM (
  SELECT id, row_number() OVER (PARTITION BY "branchId" ORDER BY "createdAt", id)::int AS rn FROM "Device"
) n WHERE d.id = n.id;
ALTER TABLE "Order" ADD COLUMN "invoiceSeq" INTEGER, ADD COLUMN "invoiceNumber" TEXT;
CREATE INDEX "Order_companyId_invoiceNumber_idx" ON "Order"("companyId", "invoiceNumber");
CREATE INDEX "Order_deviceId_invoiceSeq_idx" ON "Order"("deviceId", "invoiceSeq");

-- مستويات المناطق
ALTER TABLE "Region" ADD COLUMN "level" TEXT NOT NULL DEFAULT 'REGION';

-- أكواد الفئات والموظفين
ALTER TABLE "Category" ADD COLUMN "code" TEXT;
ALTER TABLE "User" ADD COLUMN "code" TEXT;
UPDATE "Category" c SET "code" = n.code FROM (
  SELECT id, 'CAT-' || lpad(row_number() OVER (PARTITION BY "companyId" ORDER BY "sortOrder", name, id)::text, 4, '0') AS code FROM "Category"
) n WHERE c.id = n.id;
UPDATE "User" u SET "code" = n.code FROM (
  SELECT id, 'EMP-' || lpad(row_number() OVER (PARTITION BY "companyId" ORDER BY "createdAt", id)::text, 4, '0') AS code FROM "User"
) n WHERE u.id = n.id;
INSERT INTO "DocSequence" ("companyId", "docType", "next")
SELECT "companyId", 'CODE:CAT', COUNT(*) + 1 FROM "Category" GROUP BY "companyId"
ON CONFLICT ("companyId", "docType") DO UPDATE SET "next" = GREATEST("DocSequence"."next", EXCLUDED."next");
INSERT INTO "DocSequence" ("companyId", "docType", "next")
SELECT "companyId", 'CODE:EMP', COUNT(*) + 1 FROM "User" GROUP BY "companyId"
ON CONFLICT ("companyId", "docType") DO UPDATE SET "next" = GREATEST("DocSequence"."next", EXCLUDED."next");
CREATE UNIQUE INDEX "Category_companyId_code_key" ON "Category"("companyId", "code");
CREATE UNIQUE INDEX "User_companyId_code_key" ON "User"("companyId", "code");
