-- كلمة المرور المؤقتة: تغييرها إلزامي عند أول دخول
ALTER TABLE "User" ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;
