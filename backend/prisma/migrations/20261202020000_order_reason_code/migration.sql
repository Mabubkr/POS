-- كود سبب إلغاء الفاتورة أو المرتجع (من قوائم الأسباب في لوحة التحكم)
ALTER TABLE "Order" ADD COLUMN "voidReasonCode" TEXT;
