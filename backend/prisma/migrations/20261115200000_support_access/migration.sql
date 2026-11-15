-- AlterTable
ALTER TABLE "User" ADD COLUMN "isSystem" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "SupportAccess" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'READ',
    "reason" TEXT,
    "ticketId" UUID,
    "grantedById" UUID NOT NULL,
    "grantedByName" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedByName" TEXT,
    "lastUsedAt" TIMESTAMP(3),
    "lastUsedBy" TEXT,
    "useCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportAccess_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SupportAccess_companyId_createdAt_idx" ON "SupportAccess"("companyId", "createdAt");
