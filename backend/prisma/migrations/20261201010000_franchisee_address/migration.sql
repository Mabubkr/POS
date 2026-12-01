-- Franchisee national address (buyer of the standard tax invoice)
ALTER TABLE "Franchisee"
  ADD COLUMN "street" TEXT,
  ADD COLUMN "buildingNumber" TEXT,
  ADD COLUMN "district" TEXT,
  ADD COLUMN "city" TEXT,
  ADD COLUMN "postalCode" TEXT;
