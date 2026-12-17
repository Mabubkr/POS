-- التجزئة (خاصية retail بالطلب): البيع بالقياس والباركود وملصقات الموازين.
-- إضافة فقط: أعمدة اختيارية وجداول جديدة، ولا تغيير في بيانات قائمة.
ALTER TABLE "Product" ADD COLUMN "measureUnit" TEXT;
ALTER TABLE "Product" ADD COLUMN "scaleCode" TEXT;
CREATE UNIQUE INDEX "Product_companyId_scaleCode_key" ON "Product"("companyId", "scaleCode");

ALTER TABLE "OrderItem" ADD COLUMN "measureMilli" INTEGER;
ALTER TABLE "OrderItem" ADD COLUMN "measureUnit" TEXT;
ALTER TABLE "OrderItem" ADD COLUMN "measureUnitPrice" INTEGER;
ALTER TABLE "OrderItem" ADD COLUMN "scanCode" TEXT;

CREATE TABLE "ProductBarcode" (
  "id" UUID NOT NULL,
  "companyId" UUID NOT NULL,
  "productId" UUID NOT NULL,
  "code" TEXT NOT NULL,
  "packQty" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductBarcode_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProductBarcode_companyId_code_key" ON "ProductBarcode"("companyId", "code");
CREATE INDEX "ProductBarcode_productId_idx" ON "ProductBarcode"("productId");
ALTER TABLE "ProductBarcode" ADD CONSTRAINT "ProductBarcode_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ScaleLabelFormat" (
  "id" UUID NOT NULL,
  "companyId" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "prefix" TEXT NOT NULL,
  "identityLength" INTEGER NOT NULL,
  "valueKind" TEXT NOT NULL,
  "valueLength" INTEGER NOT NULL,
  "valueDecimals" INTEGER NOT NULL,
  "priceCheckDigit" BOOLEAN NOT NULL DEFAULT false,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ScaleLabelFormat_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ScaleLabelFormat_companyId_prefix_key" ON "ScaleLabelFormat"("companyId", "prefix");
CREATE INDEX "ScaleLabelFormat_companyId_idx" ON "ScaleLabelFormat"("companyId");
