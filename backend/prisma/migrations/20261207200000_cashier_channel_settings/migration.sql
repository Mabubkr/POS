-- إعدادات الكاشير: بقاء قناة البيع بعد الطلب، ورقم السيارة إلزامي في الدرايف ثرو
ALTER TABLE "Company" ADD COLUMN "keepOrderType" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Company" ADD COLUMN "driveThruPlateRequired" BOOLEAN NOT NULL DEFAULT false;
