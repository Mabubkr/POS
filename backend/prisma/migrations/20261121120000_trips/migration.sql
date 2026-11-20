-- رحلات التوزيع
CREATE TYPE "TripStatus" AS ENUM ('PLANNED', 'DEPARTED', 'COMPLETED', 'CANCELLED');
CREATE TYPE "StopStatus" AS ENUM ('PENDING', 'DELIVERED', 'FAILED');

CREATE TABLE "Vehicle" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "plate" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Vehicle_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Trip" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "sourceId" UUID NOT NULL,
    "vehicleId" UUID,
    "driverName" TEXT,
    "driverPhone" TEXT,
    "status" "TripStatus" NOT NULL DEFAULT 'PLANNED',
    "driverToken" TEXT NOT NULL,
    "notes" TEXT,
    "createdById" UUID,
    "departedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Trip_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TripStop" (
    "id" UUID NOT NULL,
    "tripId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "branchId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "status" "StopStatus" NOT NULL DEFAULT 'PENDING',
    "deliveredAt" TIMESTAMP(3),
    "receivedBy" TEXT,
    "note" TEXT,
    "failReason" TEXT,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    CONSTRAINT "TripStop_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Vehicle_companyId_name_key" ON "Vehicle"("companyId", "name");
CREATE UNIQUE INDEX "Trip_driverToken_key" ON "Trip"("driverToken");
CREATE INDEX "Trip_companyId_date_idx" ON "Trip"("companyId", "date");
CREATE UNIQUE INDEX "Trip_companyId_number_key" ON "Trip"("companyId", "number");
CREATE INDEX "TripStop_tripId_idx" ON "TripStop"("tripId");
CREATE INDEX "TripStop_requestId_idx" ON "TripStop"("requestId");

ALTER TABLE "Trip" ADD CONSTRAINT "Trip_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TripStop" ADD CONSTRAINT "TripStop_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;
