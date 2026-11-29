-- سعر الوحدة الذي يسجّله فرع الامتياز عند استلام التوريد (بعد خصم الفاتورة) وسبب الاختلاف
ALTER TABLE "SupplyRequestLine" ADD COLUMN "receivedUnitPrice" DECIMAL(24,6);
ALTER TABLE "SupplyRequestLine" ADD COLUMN "priceReason" TEXT;
