-- قوائم الأسباب القابلة للتحرير من الإعدادات (أول نوع: نقص/رفض عند الاستلام)
CREATE TABLE "ReasonCode" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "requiresNote" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ReasonCode_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ReasonCode_companyId_kind_code_key" ON "ReasonCode"("companyId", "kind", "code");
CREATE INDEX "ReasonCode_companyId_kind_idx" ON "ReasonCode"("companyId", "kind");

-- كود السبب على أسطر الاستلام (التوريد من المستودع، وأوامر الشراء)
ALTER TABLE "SupplyRequestLine" ADD COLUMN "shortReasonCode" TEXT;
ALTER TABLE "PurchaseOrderLine" ADD COLUMN "shortReasonCode" TEXT;
