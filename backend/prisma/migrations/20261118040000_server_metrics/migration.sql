-- موارد الخادم: ملخّص كل 5 دقائق لرسوم الاستهلاك والتوصيات في لوحة المنصة
CREATE TABLE "ServerMetric" (
    "id" UUID NOT NULL,
    "instance" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "cpuAvg" DOUBLE PRECISION NOT NULL,
    "cpuMax" DOUBLE PRECISION NOT NULL,
    "memMaxMb" INTEGER NOT NULL,
    "memLimitMb" INTEGER NOT NULL,
    "heapMb" INTEGER NOT NULL,
    "loopP99Ms" DOUBLE PRECISION NOT NULL,
    "reqCount" INTEGER NOT NULL,
    "reqP95Ms" DOUBLE PRECISION,
    "err5xx" INTEGER NOT NULL,
    "dbMs" DOUBLE PRECISION,
    "dbConns" INTEGER,
    "dbMaxConns" INTEGER,
    "dbSizeMb" DOUBLE PRECISION,
    "zatcaPending" INTEGER NOT NULL,
    "postBacklog" INTEGER NOT NULL,
    "restarts" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "ServerMetric_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ServerMetric_at_idx" ON "ServerMetric"("at");
