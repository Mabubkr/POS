-- AlterTable
ALTER TABLE "Device" ADD COLUMN     "lastSyncAt" TIMESTAMP(3),
ADD COLUMN     "oldestPendingAt" TIMESTAMP(3),
ADD COLUMN     "pendingCount" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "deliveryProviderId" UUID,
ADD COLUMN     "lateSync" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "PeriodClose" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedById" UUID NOT NULL,
    "forced" BOOLEAN NOT NULL DEFAULT false,
    "snapshot" JSONB NOT NULL,
    "notes" TEXT,

    CONSTRAINT "PeriodClose_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryProvider" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "markupBp" INTEGER NOT NULL DEFAULT 0,
    "commissionBp" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "DeliveryProvider_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductChannelPrice" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "orderType" "OrderType" NOT NULL,
    "providerId" UUID,
    "price" INTEGER NOT NULL,

    CONSTRAINT "ProductChannelPrice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PeriodClose_companyId_month_idx" ON "PeriodClose"("companyId", "month");

-- CreateIndex
CREATE UNIQUE INDEX "PeriodClose_branchId_month_key" ON "PeriodClose"("branchId", "month");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryProvider_companyId_name_key" ON "DeliveryProvider"("companyId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "ProductChannelPrice_productId_orderType_providerId_key" ON "ProductChannelPrice"("productId", "orderType", "providerId");

-- CreateIndex
CREATE INDEX "Order_companyId_lateSync_idx" ON "Order"("companyId", "lateSync");

-- AddForeignKey
ALTER TABLE "ProductChannelPrice" ADD CONSTRAINT "ProductChannelPrice_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductChannelPrice" ADD CONSTRAINT "ProductChannelPrice_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "DeliveryProvider"("id") ON DELETE CASCADE ON UPDATE CASCADE;
