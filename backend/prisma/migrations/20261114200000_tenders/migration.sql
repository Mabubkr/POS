-- طرق الدفع بأكوادها والدفع المختلط

CREATE TABLE "Tender" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameEn" TEXT,
    "kind" "PaymentMethod" NOT NULL,
    "glAccount" TEXT,
    "requiresRef" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Tender_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Tender_companyId_code_key" ON "Tender"("companyId", "code");
ALTER TABLE "Tender" ADD CONSTRAINT "Tender_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Payment" ADD COLUMN "tenderId" UUID,
ADD COLUMN "tendered" INTEGER;
CREATE INDEX "Payment_tenderId_idx" ON "Payment"("tenderId");
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_tenderId_fkey" FOREIGN KEY ("tenderId") REFERENCES "Tender"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- الطرق الافتراضية لكل منشأة (تُعدَّل وتُضاف إليها من لوحة التحكم)
INSERT INTO "Tender" ("id", "companyId", "code", "name", "nameEn", "kind", "sortOrder")
SELECT gen_random_uuid(), c.id, t.code, t.name, t.name_en, t.kind::"PaymentMethod", t.ord
FROM "Company" c
CROSS JOIN (VALUES
  ('CASH', 'نقدًا', 'Cash', 'CASH', 0),
  ('MADA', 'مدى', 'mada', 'CARD', 1),
  ('CARD', 'فيزا / ماستركارد', 'Visa / Mastercard', 'CARD', 2),
  ('ONLINE', 'مدفوع أونلاين', 'Paid online', 'ONLINE', 3)
) AS t(code, name, name_en, kind, ord);

-- مدفوعات ما قبل الأكواد تُربط بالطريقة المقابلة لتصنيفها
UPDATE "Payment" p SET "tenderId" = t.id
FROM "Order" o, "Branch" b, "Tender" t
WHERE p."orderId" = o.id AND o."branchId" = b.id AND t."companyId" = b."companyId"
  AND t.code = CASE p.method WHEN 'CASH' THEN 'CASH' WHEN 'CARD' THEN 'CARD' WHEN 'ONLINE' THEN 'ONLINE' END;
