-- CreateTable
CREATE TABLE "nps_rankings" (
    "id" TEXT NOT NULL,
    "platform_id" TEXT NOT NULL,
    "snapshot_date" DATE NOT NULL,
    "group" TEXT NOT NULL,
    "rank" INTEGER NOT NULL,
    "prestataire" TEXT NOT NULL,
    "is_stp" BOOLEAN NOT NULL DEFAULT false,
    "score_final" DOUBLE PRECISION,
    "non_delivered_rate" DOUBLE PRECISION,
    "bringg_rating" DOUBLE PRECISION,
    "nps_score" DOUBLE PRECISION,
    "response_rate" DOUBLE PRECISION,
    "order_count" INTEGER,
    "detractor_pct" DOUBLE PRECISION,
    "neutral_pct" DOUBLE PRECISION,
    "promoter_pct" DOUBLE PRECISION,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "nps_rankings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "nps_responses" (
    "id" TEXT NOT NULL,
    "platform_id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "tour_code" TEXT,
    "prestataire" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "driver_1" TEXT,
    "driver_2" TEXT,
    "nps_score" INTEGER NOT NULL,
    "satisfaction" INTEGER,
    "comment" TEXT,
    "tags" TEXT,
    "source" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "nps_responses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "nps_rankings_platform_id_snapshot_date_idx" ON "nps_rankings"("platform_id", "snapshot_date");

-- CreateIndex
CREATE UNIQUE INDEX "nps_rankings_platform_id_snapshot_date_group_prestataire_key" ON "nps_rankings"("platform_id", "snapshot_date", "group", "prestataire");

-- CreateIndex
CREATE UNIQUE INDEX "nps_responses_fingerprint_key" ON "nps_responses"("fingerprint");

-- CreateIndex
CREATE INDEX "nps_responses_platform_id_date_idx" ON "nps_responses"("platform_id", "date");

-- CreateIndex
CREATE INDEX "nps_responses_date_idx" ON "nps_responses"("date");

-- AddForeignKey
ALTER TABLE "nps_rankings" ADD CONSTRAINT "nps_rankings_platform_id_fkey" FOREIGN KEY ("platform_id") REFERENCES "platforms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "nps_responses" ADD CONSTRAINT "nps_responses_platform_id_fkey" FOREIGN KEY ("platform_id") REFERENCES "platforms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

