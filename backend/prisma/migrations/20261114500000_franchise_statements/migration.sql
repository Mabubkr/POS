-- كشوف مستحقات الامتياز
CREATE TABLE "FranchiseStatement" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "franchiseeId" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "snapshot" JSONB NOT NULL,
    "netSales" INTEGER NOT NULL,
    "royalty" INTEGER NOT NULL,
    "marketing" INTEGER NOT NULL,
    "vat" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    "sapInvoiceNo" TEXT,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issuedById" UUID NOT NULL,
    "voidedAt" TIMESTAMP(3),
    "voidedById" UUID,
    "voidReason" TEXT,
    CONSTRAINT "FranchiseStatement_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "FranchiseStatement_companyId_period_idx" ON "FranchiseStatement"("companyId", "period");
CREATE INDEX "FranchiseStatement_franchiseeId_periodStart_idx" ON "FranchiseStatement"("franchiseeId", "periodStart");
