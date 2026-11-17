-- م6: ما بعد مزامنة الطلب (مستندات الهيئة، المخزون، التنبيهات) بطابور مضمون داخل معاملة الطلب
ALTER TABLE "Order" ADD COLUMN "postedAt" TIMESTAMP(3);
ALTER TABLE "Order" ADD COLUMN "postClaimAt" TIMESTAMP(3);
ALTER TABLE "Order" ADD COLUMN "zatcaDeviceDocs" JSONB;
-- الطلبات الموجودة عولجت بالمسار السابق (والمهام الدورية تسدّ أي نقص حديث)
UPDATE "Order" SET "postedAt" = "syncedAt";
-- فهرس جزئي صغير: الطلبات التي تنتظر المعالجة فقط
CREATE INDEX "Order_pending_post_idx" ON "Order"("syncedAt") WHERE "postedAt" IS NULL;
