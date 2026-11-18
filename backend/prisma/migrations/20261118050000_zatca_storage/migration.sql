-- ح5: تقليل تخزين مستندات الهيئة

-- شهادات الأجهزة (مرة لكل شهادة)
CREATE TABLE "ZatcaCertificate" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "certificate" TEXT NOT NULL,
    "validTo" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ZatcaCertificate_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ZatcaCertificate_fingerprint_key" ON "ZatcaCertificate"("fingerprint");
CREATE INDEX "ZatcaCertificate_deviceId_idx" ON "ZatcaCertificate"("deviceId");
ALTER TABLE "ZatcaCertificate" ADD CONSTRAINT "ZatcaCertificate_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- الملف الموقّع على الجهاز يُعاد بناؤه من بياناته وتوقيعه
ALTER TABLE "ZatcaDocument" ALTER COLUMN "xml" DROP NOT NULL;
ALTER TABLE "ZatcaDocument" ADD COLUMN "signature" TEXT;
ALTER TABLE "ZatcaDocument" ADD COLUMN "signingTime" TIMESTAMP(3);
ALTER TABLE "ZatcaDocument" ADD COLUMN "certificateId" UUID;
ALTER TABLE "ZatcaDocument" ADD CONSTRAINT "ZatcaDocument_certificateId_fkey" FOREIGN KEY ("certificateId") REFERENCES "ZatcaCertificate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- رد الهيئة الكامل يُحفظ للمرفوض فقط
UPDATE "ZatcaDocument" SET "response" = "response" - 'raw'
WHERE "status" IN ('REPORTED', 'WARNING') AND "response" ? 'raw';

-- مستندات الجهاز على الطلب نسخة مؤقتة: لا حاجة لها بعد معالجته
UPDATE "Order" SET "zatcaDeviceDocs" = NULL WHERE "zatcaDeviceDocs" IS NOT NULL AND "postedAt" IS NOT NULL;
