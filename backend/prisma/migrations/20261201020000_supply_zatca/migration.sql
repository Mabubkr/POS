-- Server-side EGS unit and ZATCA-cleared standard supply documents
CREATE TABLE "SupplyEgs" (
  "id" UUID NOT NULL,
  "companyId" UUID NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'NONE',
  "env" TEXT,
  "privateKey" TEXT,
  "complianceToken" TEXT,
  "complianceSecret" TEXT,
  "complianceRequestId" TEXT,
  "token" TEXT,
  "secret" TEXT,
  "csidExpires" TIMESTAMP(3),
  "onboardedAt" TIMESTAMP(3),
  "log" JSONB,
  "icv" INTEGER NOT NULL DEFAULT 0,
  "lastHash" TEXT NOT NULL DEFAULT 'NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==',
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SupplyEgs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SupplyEgs_companyId_key" ON "SupplyEgs"("companyId");

CREATE TABLE "SupplyZatcaDoc" (
  "id" UUID NOT NULL,
  "companyId" UUID NOT NULL,
  "requestId" UUID NOT NULL,
  "creditNoteId" UUID,
  "type" "ZatcaDocType" NOT NULL,
  "number" TEXT NOT NULL,
  "icv" INTEGER NOT NULL,
  "hash" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "xml" TEXT NOT NULL,
  "qrCode" TEXT,
  "response" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SupplyZatcaDoc_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SupplyZatcaDoc_companyId_idx" ON "SupplyZatcaDoc"("companyId");
CREATE INDEX "SupplyZatcaDoc_requestId_idx" ON "SupplyZatcaDoc"("requestId");
-- one cleared invoice per request, one cleared note per credit note
CREATE UNIQUE INDEX "SupplyZatcaDoc_invoice_key" ON "SupplyZatcaDoc"("requestId") WHERE "creditNoteId" IS NULL;
CREATE UNIQUE INDEX "SupplyZatcaDoc_note_key" ON "SupplyZatcaDoc"("creditNoteId") WHERE "creditNoteId" IS NOT NULL;