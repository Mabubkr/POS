-- أبطأ الشاشات وتفصيل اتصالات قاعدة البيانات في موارد الخادم
ALTER TABLE "ServerMetric"
  ADD COLUMN "dbPeakConns" INTEGER,
  ADD COLUMN "dbActive" INTEGER,
  ADD COLUMN "dbIdle" INTEGER,
  ADD COLUMN "dbIdleTx" INTEGER,
  ADD COLUMN "dbLongestMs" INTEGER,
  ADD COLUMN "dbCacheHit" DOUBLE PRECISION,
  ADD COLUMN "dbDeadlocks" INTEGER;

CREATE TABLE "RouteMetric" (
    "id" UUID NOT NULL,
    "instance" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "method" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "sumMs" DOUBLE PRECISION NOT NULL,
    "p95Ms" DOUBLE PRECISION NOT NULL,
    "maxMs" DOUBLE PRECISION NOT NULL,
    "slow" INTEGER NOT NULL,
    "err5xx" INTEGER NOT NULL,
    CONSTRAINT "RouteMetric_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "RouteMetric_at_idx" ON "RouteMetric"("at");
