-- CreateEnum
CREATE TYPE "ZatcaDocType" AS ENUM ('INVOICE', 'CREDIT_NOTE');

-- CreateEnum
CREATE TYPE "ZatcaDocStatus" AS ENUM ('PENDING', 'REPORTED', 'WARNING', 'REJECTED', 'FAILED');

-- AlterTable
ALTER TABLE "Branch" ADD COLUMN     "buildingNumber" TEXT,
ADD COLUMN     "district" TEXT,
ADD COLUMN     "postalCode" TEXT,
ADD COLUMN     "street" TEXT;

-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "logoUrl" TEXT,
ADD COLUMN     "zatcaMode" TEXT NOT NULL DEFAULT 'SIMULATION';

-- CreateTable
CREATE TABLE "ZatcaDocument" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "type" "ZatcaDocType" NOT NULL,
    "number" TEXT NOT NULL,
    "icv" INTEGER NOT NULL,
    "hash" TEXT NOT NULL,
    "previousHash" TEXT NOT NULL,
    "xml" TEXT NOT NULL,
    "qrCode" TEXT,
    "total" INTEGER NOT NULL,
    "vatAmount" INTEGER NOT NULL,
    "status" "ZatcaDocStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "response" JSONB,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ZatcaDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ZatcaDocument_companyId_status_idx" ON "ZatcaDocument"("companyId", "status");

-- CreateIndex
CREATE INDEX "ZatcaDocument_status_nextAttemptAt_idx" ON "ZatcaDocument"("status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "ZatcaDocument_orderId_type_key" ON "ZatcaDocument"("orderId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "ZatcaDocument_deviceId_icv_key" ON "ZatcaDocument"("deviceId", "icv");

-- AddForeignKey
ALTER TABLE "ZatcaDocument" ADD CONSTRAINT "ZatcaDocument_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ZatcaDocument" ADD CONSTRAINT "ZatcaDocument_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ZatcaDocument" ADD CONSTRAINT "ZatcaDocument_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
