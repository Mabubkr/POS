-- الدفعات وتواريخ الانتهاء
ALTER TABLE "StockMovement" ADD COLUMN "expiryDate" DATE;
ALTER TABLE "PurchaseInvoiceLine" ADD COLUMN "expiryDate" DATE;
ALTER TABLE "SupplyRequestLine" ADD COLUMN "issueLots" JSONB;
