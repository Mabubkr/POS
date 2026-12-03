-- نسخة تطبيق الكاشير لكل جهاز، وأقل نسخة مسموحة للمنشأة
ALTER TABLE "Device" ADD COLUMN "appVersion" TEXT, ADD COLUMN "appBuild" INTEGER;
ALTER TABLE "Company" ADD COLUMN "cashierMinBuild" INTEGER;
