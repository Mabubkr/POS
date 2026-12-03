-- الأسطول: مالك المركبة (المنشأة أو امتياز)، بياناتها وتواريخ انتهاء وثائقها، سجل السائقين، تكاليف الرحلات ورحلات الاستلام

ALTER TABLE "InventoryItem" ADD COLUMN "unitWeightKg" DECIMAL(12,4);

DROP INDEX IF EXISTS "Vehicle_companyId_name_key";
ALTER TABLE "Vehicle"
  ADD COLUMN "franchiseeId" UUID,
  ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'VAN',
  ADD COLUMN "refrigerated" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "capacityKg" INTEGER,
  ADD COLUMN "registrationExpiry" DATE,
  ADD COLUMN "insuranceExpiry" DATE,
  ADD COLUMN "inspectionExpiry" DATE,
  ADD COLUMN "nextServiceDate" DATE,
  ADD COLUMN "nextServiceKm" INTEGER,
  ADD COLUMN "odometerKm" INTEGER,
  ADD COLUMN "notes" TEXT;
CREATE INDEX "Vehicle_companyId_franchiseeId_idx" ON "Vehicle"("companyId", "franchiseeId");
ALTER TABLE "Vehicle" ADD CONSTRAINT "Vehicle_franchiseeId_fkey" FOREIGN KEY ("franchiseeId") REFERENCES "Franchisee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "Driver" (
  "id" UUID NOT NULL,
  "companyId" UUID NOT NULL,
  "franchiseeId" UUID,
  "name" TEXT NOT NULL,
  "phone" TEXT,
  "licenseNumber" TEXT,
  "licenseExpiry" DATE,
  "notes" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Driver_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Driver_companyId_franchiseeId_idx" ON "Driver"("companyId", "franchiseeId");
ALTER TABLE "Driver" ADD CONSTRAINT "Driver_franchiseeId_fkey" FOREIGN KEY ("franchiseeId") REFERENCES "Franchisee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Trip"
  ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'DELIVERY',
  ADD COLUMN "franchiseeId" UUID,
  ADD COLUMN "driverId" UUID,
  ADD COLUMN "plannedAt" TIMESTAMP(3),
  ADD COLUMN "loadKg" INTEGER,
  ADD COLUMN "startOdometer" INTEGER,
  ADD COLUMN "endOdometer" INTEGER,
  ADD COLUMN "fuelCost" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "otherCost" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "costNote" TEXT,
  ADD COLUMN "closeReason" TEXT;
CREATE INDEX "Trip_companyId_franchiseeId_idx" ON "Trip"("companyId", "franchiseeId");
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "TripStop" ADD COLUMN "returnedAt" TIMESTAMP(3);
