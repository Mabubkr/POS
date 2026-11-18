-- AlterTable
ALTER TABLE "Branch" ALTER COLUMN "pinSalt" SET DEFAULT md5(random()::text || clock_timestamp()::text);
