-- CreateTable
CREATE TABLE "CompanyFeature" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "feature" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "note" TEXT,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompanyFeature_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CompanyFeature_companyId_feature_key" ON "CompanyFeature"("companyId", "feature");

-- AddForeignKey
ALTER TABLE "CompanyFeature" ADD CONSTRAINT "CompanyFeature_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- خاصية «التحليلات الذكية» الجديدة: ضمن باقة المؤسسات والباقة التجريبية
UPDATE "Plan" SET "features" = array_append("features", 'insights')
WHERE "code" IN ('enterprise', 'trial') AND NOT ('insights' = ANY("features"));
