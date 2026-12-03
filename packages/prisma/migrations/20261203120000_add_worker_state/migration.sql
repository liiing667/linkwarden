-- CreateTable
CREATE TABLE "WorkerState" (
    "id" SERIAL NOT NULL,
    "mode" TEXT NOT NULL,
    "cursorUserId" INTEGER,
    "batchId" TEXT,
    "batchStartedAt" TIMESTAMP(3),
    "batchCompletedAt" TIMESTAMP(3),
    "batchTarget" INTEGER NOT NULL DEFAULT 0,
    "batchLinkIds" JSONB NOT NULL DEFAULT '[]',
    "batchUserIds" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkerState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WorkerState_mode_key" ON "WorkerState"("mode");
