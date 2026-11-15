-- فهارس لحجم 500 فرع
CREATE INDEX "Order_branchId_businessDate_idx" ON "Order"("branchId", "businessDate");
CREATE INDEX "Order_companyId_createdAt_idx" ON "Order"("companyId", "createdAt");
CREATE INDEX "Order_shiftId_idx" ON "Order"("shiftId");
CREATE INDEX "BusinessDay_status_date_idx" ON "BusinessDay"("status", "date");

-- تجميعات المبيعات اليومية
CREATE TABLE "SalesDayOrder" (
    "branchId" UUID NOT NULL, "businessDate" DATE NOT NULL, "type" "OrderType" NOT NULL, "userId" UUID NOT NULL, "deviceId" UUID NOT NULL, "providerKey" UUID NOT NULL, "s" INTEGER NOT NULL,
    "companyId" UUID NOT NULL, "deliveryProviderId" UUID, "cnt" INTEGER NOT NULL, "subtotal" BIGINT NOT NULL, "discount" BIGINT NOT NULL, "vatAmount" BIGINT NOT NULL, "total" BIGINT NOT NULL,
    CONSTRAINT "SalesDayOrder_pkey" PRIMARY KEY ("branchId", "businessDate", "type", "userId", "deviceId", "providerKey", "s")
);
CREATE INDEX "SalesDayOrder_companyId_businessDate_idx" ON "SalesDayOrder"("companyId", "businessDate");

CREATE TABLE "SalesDayHour" (
    "branchId" UUID NOT NULL, "businessDate" DATE NOT NULL, "hr" INTEGER NOT NULL, "type" "OrderType" NOT NULL, "s" INTEGER NOT NULL,
    "companyId" UUID NOT NULL, "cnt" INTEGER NOT NULL, "subtotal" BIGINT NOT NULL, "discount" BIGINT NOT NULL, "vatAmount" BIGINT NOT NULL, "total" BIGINT NOT NULL,
    CONSTRAINT "SalesDayHour_pkey" PRIMARY KEY ("branchId", "businessDate", "hr", "type", "s")
);
CREATE INDEX "SalesDayHour_companyId_businessDate_idx" ON "SalesDayHour"("companyId", "businessDate");

CREATE TABLE "SalesDayLine" (
    "branchId" UUID NOT NULL, "businessDate" DATE NOT NULL, "productId" UUID NOT NULL, "type" "OrderType" NOT NULL, "s" INTEGER NOT NULL,
    "companyId" UUID NOT NULL, "quantity" BIGINT NOT NULL, "gross" BIGINT NOT NULL,
    "net" DOUBLE PRECISION NOT NULL, "disc" DOUBLE PRECISION NOT NULL, "vat" DOUBLE PRECISION NOT NULL,
    CONSTRAINT "SalesDayLine_pkey" PRIMARY KEY ("branchId", "businessDate", "productId", "type", "s")
);
CREATE INDEX "SalesDayLine_companyId_businessDate_idx" ON "SalesDayLine"("companyId", "businessDate");

CREATE TABLE "SalesDayPayment" (
    "branchId" UUID NOT NULL, "businessDate" DATE NOT NULL, "method" "PaymentMethod" NOT NULL, "tenderKey" UUID NOT NULL, "hr" INTEGER NOT NULL, "s" INTEGER NOT NULL,
    "companyId" UUID NOT NULL, "tenderId" UUID, "cnt" INTEGER NOT NULL, "amount" BIGINT NOT NULL,
    CONSTRAINT "SalesDayPayment_pkey" PRIMARY KEY ("branchId", "businessDate", "method", "tenderKey", "hr", "s")
);
CREATE INDEX "SalesDayPayment_companyId_businessDate_idx" ON "SalesDayPayment"("companyId", "businessDate");

CREATE TABLE "SalesDayCost" (
    "branchId" UUID NOT NULL, "businessDate" DATE NOT NULL, "companyId" UUID NOT NULL, "cogs" DECIMAL(24,6) NOT NULL,
    CONSTRAINT "SalesDayCost_pkey" PRIMARY KEY ("branchId", "businessDate")
);
CREATE INDEX "SalesDayCost_companyId_businessDate_idx" ON "SalesDayCost"("companyId", "businessDate");

ALTER TABLE "BusinessDay" ADD COLUMN "rolledAt" TIMESTAMP(3);
