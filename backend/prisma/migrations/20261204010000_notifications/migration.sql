-- الإشعارات: صندوق إرسال البريد والرسائل، ونسيت كلمة المرور، وإعدادات المنشأة، وجوال المستخدم
ALTER TABLE "Company" ADD COLUMN "notifyDigest" BOOLEAN NOT NULL DEFAULT true, ADD COLUMN "notifySms" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "digestSentOn" DATE;
ALTER TABLE "User" ADD COLUMN "phone" TEXT;
CREATE TABLE "Notification" (
  "id" UUID NOT NULL, "companyId" UUID, "userId" UUID, "channel" TEXT NOT NULL, "to" TEXT NOT NULL, "subject" TEXT, "body" TEXT NOT NULL, "html" TEXT,
  "kind" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'PENDING', "attempts" INTEGER NOT NULL DEFAULT 0, "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastError" TEXT, "sentAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Notification_status_nextAttemptAt_idx" ON "Notification"("status", "nextAttemptAt");
CREATE INDEX "Notification_companyId_createdAt_idx" ON "Notification"("companyId", "createdAt");
CREATE TABLE "PasswordReset" (
  "id" UUID NOT NULL, "userId" UUID NOT NULL, "tokenHash" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL, "usedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PasswordReset_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PasswordReset_tokenHash_key" ON "PasswordReset"("tokenHash");
CREATE INDEX "PasswordReset_userId_idx" ON "PasswordReset"("userId");
