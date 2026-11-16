-- AlterTable
ALTER TABLE "Company" ADD COLUMN "menuCoverUrl" TEXT,
ADD COLUMN "menuColor" TEXT,
ADD COLUMN "menuDark" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Category" ADD COLUMN "menuImageUrl" TEXT,
ADD COLUMN "menuHidden" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Product" ADD COLUMN "allergens" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "menuTags" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "menuHidden" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "MenuBanner" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "title" TEXT,
    "titleEn" TEXT,
    "subtitle" TEXT,
    "subtitleEn" TEXT,
    "imageUrl" TEXT NOT NULL,
    "linkType" TEXT NOT NULL DEFAULT 'NONE',
    "linkId" UUID,
    "branchIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MenuBanner_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MenuBanner_companyId_sortOrder_idx" ON "MenuBanner"("companyId", "sortOrder");

-- AddForeignKey
ALTER TABLE "MenuBanner" ADD CONSTRAINT "MenuBanner_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
