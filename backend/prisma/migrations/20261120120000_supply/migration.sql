-- التوريد للفروع: أنواع المواقع، مستويات التوريد، قوائم أسعار الامتياز، طلبات التوريد

ALTER TYPE "MovementType" ADD VALUE IF NOT EXISTS 'SUPPLY_SALE';
ALTER TYPE "MovementType" ADD VALUE IF NOT EXISTS 'SUPPLY_RECEIPT';

ALTER TABLE "Branch"
  ADD COLUMN "locationType" TEXT NOT NULL DEFAULT 'STORE',
  ADD COLUMN "supplySourceId" UUID,
  ADD COLUMN "deliveryMode" TEXT NOT NULL DEFAULT 'DELIVERY';

ALTER TABLE "InventoryItem"
  ADD COLUMN "supplyMode" TEXT NOT NULL DEFAULT 'WAREHOUSE',
  ADD COLUMN "franchisePolicy" TEXT NOT NULL DEFAULT 'MANDATORY',
  ADD COLUMN "shelfLifeDays" INTEGER;

ALTER TABLE "Company" ADD COLUMN "supplyFlow" JSONB;

ALTER TABLE "JournalLine" ADD COLUMN "franchiseeId" UUID;

CREATE TABLE "ParLevel" (
  "companyId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "itemId" UUID NOT NULL,
  "minQty" DECIMAL(18,4) NOT NULL,
  "maxQty" DECIMAL(18,4) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ParLevel_pkey" PRIMARY KEY ("branchId","itemId")
);
CREATE INDEX "ParLevel_companyId_idx" ON "ParLevel"("companyId");

CREATE TABLE "SupplyPriceList" (
  "id" UUID NOT NULL,
  "companyId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "franchiseeId" UUID,
  "validFrom" DATE NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SupplyPriceList_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SupplyPriceList_companyId_idx" ON "SupplyPriceList"("companyId");

CREATE TABLE "SupplyPrice" (
  "listId" UUID NOT NULL,
  "itemId" UUID NOT NULL,
  "unitPrice" DECIMAL(24,6) NOT NULL,
  CONSTRAINT "SupplyPrice_pkey" PRIMARY KEY ("listId","itemId")
);
ALTER TABLE "SupplyPrice" ADD CONSTRAINT "SupplyPrice_listId_fkey" FOREIGN KEY ("listId") REFERENCES "SupplyPriceList"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TYPE "SupplyStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'REVIEWED', 'APPROVED', 'ISSUED', 'RECEIVED', 'REJECTED', 'CANCELLED');

CREATE TABLE "SupplyRequest" (
  "id" UUID NOT NULL,
  "companyId" UUID NOT NULL,
  "number" TEXT NOT NULL,
  "branchId" UUID NOT NULL,
  "sourceId" UUID NOT NULL,
  "franchiseeId" UUID,
  "status" "SupplyStatus" NOT NULL DEFAULT 'DRAFT',
  "deliveryMode" TEXT NOT NULL DEFAULT 'DELIVERY',
  "urgent" BOOLEAN NOT NULL DEFAULT false,
  "note" TEXT,
  "via" TEXT NOT NULL DEFAULT 'DASHBOARD',
  "rejectReason" TEXT,
  "createdById" UUID,
  "submittedAt" TIMESTAMP(3),
  "reviewedAt" TIMESTAMP(3),
  "reviewedById" UUID,
  "approvedAt" TIMESTAMP(3),
  "approvedById" UUID,
  "issuedAt" TIMESTAMP(3),
  "issuedById" UUID,
  "handedTo" TEXT,
  "receivedAt" TIMESTAMP(3),
  "receivedById" UUID,
  "costValue" INTEGER NOT NULL DEFAULT 0,
  "taxRateBp" INTEGER NOT NULL DEFAULT 0,
  "netAmount" INTEGER NOT NULL DEFAULT 0,
  "vatAmount" INTEGER NOT NULL DEFAULT 0,
  "totalAmount" INTEGER NOT NULL DEFAULT 0,
  "invoiceNumber" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SupplyRequest_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SupplyRequest_companyId_number_key" ON "SupplyRequest"("companyId", "number");
CREATE INDEX "SupplyRequest_companyId_status_idx" ON "SupplyRequest"("companyId", "status");
CREATE INDEX "SupplyRequest_branchId_status_idx" ON "SupplyRequest"("branchId", "status");
CREATE INDEX "SupplyRequest_sourceId_status_idx" ON "SupplyRequest"("sourceId", "status");

CREATE TABLE "SupplyRequestLine" (
  "id" UUID NOT NULL,
  "requestId" UUID NOT NULL,
  "itemId" UUID NOT NULL,
  "suggestedQty" DECIMAL(18,4),
  "requestedQty" DECIMAL(18,4) NOT NULL,
  "approvedQty" DECIMAL(18,4),
  "issuedQty" DECIMAL(18,4),
  "receivedQty" DECIMAL(18,4),
  "unitPrice" DECIMAL(24,6),
  "issuedValue" INTEGER NOT NULL DEFAULT 0,
  "lineAmount" INTEGER NOT NULL DEFAULT 0,
  "shortReason" TEXT,
  "expiryDate" DATE,
  CONSTRAINT "SupplyRequestLine_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SupplyRequestLine_requestId_idx" ON "SupplyRequestLine"("requestId");
ALTER TABLE "SupplyRequestLine" ADD CONSTRAINT "SupplyRequestLine_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "SupplyRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
