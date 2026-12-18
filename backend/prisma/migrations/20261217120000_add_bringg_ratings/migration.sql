-- CreateTable
CREATE TABLE "bringg_tours" (
    "id" TEXT NOT NULL,
    "platform_id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "tour_code" TEXT NOT NULL,
    "prestataire" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "driver_1" TEXT,
    "driver_2" TEXT,
    "client_count" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bringg_tours_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bringg_ratings" (
    "id" TEXT NOT NULL,
    "platform_id" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "tour_code" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "reasons" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bringg_ratings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "bringg_tours_date_idx" ON "bringg_tours"("date");

-- CreateIndex
CREATE UNIQUE INDEX "bringg_tours_platform_id_date_tour_code_key" ON "bringg_tours"("platform_id", "date", "tour_code");

-- CreateIndex
CREATE INDEX "bringg_ratings_platform_id_date_tour_code_idx" ON "bringg_ratings"("platform_id", "date", "tour_code");

-- CreateIndex
CREATE UNIQUE INDEX "bringg_ratings_platform_id_external_id_key" ON "bringg_ratings"("platform_id", "external_id");

-- AddForeignKey
ALTER TABLE "bringg_tours" ADD CONSTRAINT "bringg_tours_platform_id_fkey" FOREIGN KEY ("platform_id") REFERENCES "platforms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bringg_ratings" ADD CONSTRAINT "bringg_ratings_platform_id_fkey" FOREIGN KEY ("platform_id") REFERENCES "platforms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

