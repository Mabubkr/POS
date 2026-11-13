-- يوم العمل: بداية اليوم للمنشأة، وتاريخ يوم العمل للوردية والطلب، وجدول إقفال اليوم لكل فرع

ALTER TABLE "Company" ADD COLUMN "dayCutoffMinutes" INTEGER NOT NULL DEFAULT 240;

ALTER TABLE "Shift" ADD COLUMN "businessDate" DATE;
UPDATE "Shift" s SET "businessDate" = (s."openedAt" + interval '3 hours' - make_interval(mins => c."dayCutoffMinutes"))::date
FROM "Branch" b JOIN "Company" c ON c.id = b."companyId" WHERE b.id = s."branchId";
ALTER TABLE "Shift" ALTER COLUMN "businessDate" SET NOT NULL;
CREATE INDEX "Shift_branchId_businessDate_idx" ON "Shift"("branchId", "businessDate");

ALTER TABLE "Order" ADD COLUMN "businessDate" DATE;
UPDATE "Order" o SET "businessDate" = s."businessDate" FROM "Shift" s WHERE s.id = o."shiftId";
UPDATE "Order" o SET "businessDate" = (o."createdAt" + interval '3 hours' - make_interval(mins => c."dayCutoffMinutes"))::date
FROM "Company" c WHERE c.id = o."companyId" AND o."businessDate" IS NULL;
ALTER TABLE "Order" ALTER COLUMN "businessDate" SET NOT NULL;
CREATE INDEX "Order_companyId_businessDate_idx" ON "Order"("companyId", "businessDate");

CREATE TABLE "BusinessDay" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "closedAt" TIMESTAMP(3),
    "snapshot" JSONB,
    "lateOrders" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BusinessDay_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BusinessDay_branchId_date_key" ON "BusinessDay"("branchId", "date");
CREATE INDEX "BusinessDay_companyId_date_idx" ON "BusinessDay"("companyId", "date");
