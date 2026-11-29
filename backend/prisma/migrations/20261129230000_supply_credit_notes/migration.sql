-- إشعارات دائنة على فواتير توريد الامتياز: نقص الاستلام (تلقائي أو باعتماد) وتخفيض السعر (يدوي)
CREATE TABLE "SupplyCreditNote" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "taxRateBp" INTEGER NOT NULL,
    "netAmount" INTEGER NOT NULL,
    "vatAmount" INTEGER NOT NULL,
    "totalAmount" INTEGER NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    CONSTRAINT "SupplyCreditNote_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SupplyCreditNote_companyId_number_key" ON "SupplyCreditNote"("companyId", "number");
CREATE INDEX "SupplyCreditNote_companyId_status_idx" ON "SupplyCreditNote"("companyId", "status");
CREATE INDEX "SupplyCreditNote_requestId_idx" ON "SupplyCreditNote"("requestId");
ALTER TABLE "SupplyCreditNote" ADD CONSTRAINT "SupplyCreditNote_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "SupplyRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "SupplyCreditNoteLine" (
    "id" UUID NOT NULL,
    "noteId" UUID NOT NULL,
    "lineId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "netAmount" INTEGER NOT NULL,
    CONSTRAINT "SupplyCreditNoteLine_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SupplyCreditNoteLine_noteId_idx" ON "SupplyCreditNoteLine"("noteId");
ALTER TABLE "SupplyCreditNoteLine" ADD CONSTRAINT "SupplyCreditNoteLine_noteId_fkey" FOREIGN KEY ("noteId") REFERENCES "SupplyCreditNote"("id") ON DELETE CASCADE ON UPDATE CASCADE;
