-- كلمة مرور مؤقتة لأعضاء فريق المنصة (التشغيل الأول أو التي يضعها المالك)
ALTER TABLE "PlatformAdmin" ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;
