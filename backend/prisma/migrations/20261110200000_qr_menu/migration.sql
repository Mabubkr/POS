-- AlterTable
ALTER TABLE "Branch" ADD COLUMN     "menuCode" TEXT,
ADD COLUMN     "menuEnabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Company" ADD COLUMN     "menuNote" TEXT;

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "calories" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "Branch_menuCode_key" ON "Branch"("menuCode");

-- المنيو الإلكتروني ضمن الباقات التجريبية والاحترافية والمؤسسات
UPDATE "Plan" SET "features" = array_append("features", 'qrmenu')
WHERE "code" IN ('trial', 'pro', 'enterprise') AND NOT ('qrmenu' = ANY("features"));
