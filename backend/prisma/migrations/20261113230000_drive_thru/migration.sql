-- الدرايف ثرو: نوع طلب، بيانات السيارة والعميل، أوقات الخدمة؛ وإقفال اليوم بآخر وردية

ALTER TYPE "OrderType" ADD VALUE 'DRIVE_THRU';

ALTER TABLE "Company" ADD COLUMN "orderTypes" TEXT[] DEFAULT ARRAY['TAKEAWAY', 'DINE_IN', 'DELIVERY']::TEXT[];

ALTER TABLE "Order" ADD COLUMN "carPlate" TEXT,
ADD COLUMN "carColor" TEXT,
ADD COLUMN "customerPhone" TEXT,
ADD COLUMN "startedAt" TIMESTAMP(3),
ADD COLUMN "deliveredAt" TIMESTAMP(3);

ALTER TABLE "Shift" ADD COLUMN "endsDay" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "BusinessDay" ADD COLUMN "closeRequestedAt" TIMESTAMP(3);
