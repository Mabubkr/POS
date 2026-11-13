-- الهيكل التنظيمي: المناطق، شركات الامتياز، وحقول الفرع

CREATE TABLE "Region" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameEn" TEXT,
    "parentId" UUID,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Region_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Region_companyId_code_key" ON "Region"("companyId", "code");
CREATE INDEX "Region_companyId_idx" ON "Region"("companyId");
ALTER TABLE "Region" ADD CONSTRAINT "Region_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Region" ADD CONSTRAINT "Region_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Region"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "Franchisee" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameEn" TEXT,
    "vatNumber" TEXT,
    "crNumber" TEXT,
    "contactName" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "royaltyBp" INTEGER NOT NULL DEFAULT 0,
    "marketingBp" INTEGER NOT NULL DEFAULT 0,
    "marketingThreshold" INTEGER,
    "feePeriod" TEXT NOT NULL DEFAULT 'MONTHLY',
    "notes" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Franchisee_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Franchisee_companyId_code_key" ON "Franchisee"("companyId", "code");
CREATE INDEX "Franchisee_companyId_idx" ON "Franchisee"("companyId");
ALTER TABLE "Franchisee" ADD CONSTRAINT "Franchisee_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Branch" ADD COLUMN "code" TEXT,
ADD COLUMN "regionId" UUID,
ADD COLUMN "ownership" TEXT NOT NULL DEFAULT 'OWNED',
ADD COLUMN "franchiseeId" UUID,
ADD COLUMN "costCenter" TEXT,
ADD COLUMN "warehouseCode" TEXT,
ADD COLUMN "cashAccount" TEXT,
ADD COLUMN "paymentProvider" TEXT,
ADD COLUMN "status" TEXT NOT NULL DEFAULT 'ACTIVE';

-- الفروع المعطلة سابقًا = مغلقة
UPDATE "Branch" SET "status" = 'CLOSED' WHERE "isActive" = false;

CREATE UNIQUE INDEX "Branch_companyId_code_key" ON "Branch"("companyId", "code");
CREATE INDEX "Branch_regionId_idx" ON "Branch"("regionId");
CREATE INDEX "Branch_franchiseeId_idx" ON "Branch"("franchiseeId");
ALTER TABLE "Branch" ADD CONSTRAINT "Branch_regionId_fkey" FOREIGN KEY ("regionId") REFERENCES "Region"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Branch" ADD CONSTRAINT "Branch_franchiseeId_fkey" FOREIGN KEY ("franchiseeId") REFERENCES "Franchisee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
