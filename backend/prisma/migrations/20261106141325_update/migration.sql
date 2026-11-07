-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "discountById" UUID,
ADD COLUMN     "voidReason" TEXT,
ADD COLUMN     "voidedAt" TIMESTAMP(3),
ADD COLUMN     "voidedById" UUID;
