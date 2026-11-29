-- مشتريات نقدية من الفرع (بقالة): يدفعها الكاشير من الدرج وتدخل المخزون بسعرها
CREATE TABLE "PettyPurchase" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "shiftId" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "vendorName" TEXT,
    "total" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "pendingReason" TEXT,
    "problem" TEXT,
    "receiptUrl" TEXT,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "businessDate" DATE NOT NULL,
    "postedAt" TIMESTAMP(3),
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    CONSTRAINT "PettyPurchase_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PettyPurchase_companyId_number_key" ON "PettyPurchase"("companyId", "number");
CREATE INDEX "PettyPurchase_companyId_status_idx" ON "PettyPurchase"("companyId", "status");
CREATE INDEX "PettyPurchase_branchId_businessDate_idx" ON "PettyPurchase"("branchId", "businessDate");

CREATE TABLE "PettyPurchaseLine" (
    "id" UUID NOT NULL,
    "purchaseId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "total" INTEGER NOT NULL,
    CONSTRAINT "PettyPurchaseLine_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PettyPurchaseLine_purchaseId_idx" ON "PettyPurchaseLine"("purchaseId");
ALTER TABLE "PettyPurchaseLine" ADD CONSTRAINT "PettyPurchaseLine_purchaseId_fkey" FOREIGN KEY ("purchaseId") REFERENCES "PettyPurchase"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PettyPurchaseLine" ADD CONSTRAINT "PettyPurchaseLine_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
