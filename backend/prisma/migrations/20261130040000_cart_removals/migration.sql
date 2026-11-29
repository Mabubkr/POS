-- أصناف حُذفت من طلبات لم تُدفع (رقابة على الكاشير)
CREATE TABLE "CartRemoval" (
  "id" UUID NOT NULL,
  "companyId" UUID NOT NULL,
  "branchId" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "userId" UUID,
  "shiftId" UUID,
  "productId" UUID,
  "name" TEXT NOT NULL,
  "unitPrice" INTEGER NOT NULL,
  "quantity" INTEGER NOT NULL DEFAULT 1,
  "cartTotal" INTEGER NOT NULL,
  "businessDate" DATE NOT NULL,
  "removedAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CartRemoval_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CartRemoval_companyId_businessDate_idx" ON "CartRemoval"("companyId", "businessDate");
CREATE INDEX "CartRemoval_shiftId_idx" ON "CartRemoval"("shiftId");
