-- أوامر الشراء للفروع: المورّد يوصّل مباشرة، والفرع يستلم، والفاتورة تُقفل «بضاعة بانتظار الفاتورة»
ALTER TABLE "PurchaseInvoiceLine" ADD COLUMN "poLineId" UUID;

CREATE TYPE "PoStatus" AS ENUM ('DRAFT', 'SENT', 'RECEIVED', 'CLOSED', 'CANCELLED');

CREATE TABLE "PurchaseOrder" (
  "id" UUID NOT NULL,
  "companyId" UUID NOT NULL,
  "number" TEXT NOT NULL,
  "supplierId" UUID NOT NULL,
  "status" "PoStatus" NOT NULL DEFAULT 'DRAFT',
  "deliveryDate" DATE NOT NULL,
  "adjustUntil" TIMESTAMP(3),
  "notes" TEXT,
  "createdById" UUID,
  "sentAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PurchaseOrder_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PurchaseOrder_companyId_number_key" ON "PurchaseOrder"("companyId", "number");
CREATE INDEX "PurchaseOrder_companyId_status_deliveryDate_idx" ON "PurchaseOrder"("companyId", "status", "deliveryDate");

CREATE TABLE "PurchaseOrderLine" (
  "id" UUID NOT NULL,
  "orderId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "itemId" UUID NOT NULL,
  "quantity" DECIMAL(18,4) NOT NULL,
  "unitPrice" DECIMAL(24,6) NOT NULL,
  "taxRateBp" INTEGER NOT NULL DEFAULT 1500,
  "receivedQty" DECIMAL(18,4),
  "receivedValue" INTEGER NOT NULL DEFAULT 0,
  "receivedAt" TIMESTAMP(3),
  "receivedById" UUID,
  "shortReason" TEXT,
  "expiryDate" DATE,
  "invoiceLineId" UUID,
  CONSTRAINT "PurchaseOrderLine_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PurchaseOrderLine_orderId_idx" ON "PurchaseOrderLine"("orderId");
CREATE INDEX "PurchaseOrderLine_branchId_idx" ON "PurchaseOrderLine"("branchId");
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "PurchaseOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
