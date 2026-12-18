-- CreateEnum
CREATE TYPE "ExportKind" AS ENUM ('responses', 'sessions', 'viewers');

-- CreateEnum
CREATE TYPE "ExportFrequency" AS ENUM ('daily', 'weekly');

-- DropIndex
DROP INDEX "TranscriptChunk_embedding_hnsw";

-- CreateTable
CREATE TABLE "ScheduledExport" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "ExportKind" NOT NULL,
    "videoId" TEXT,
    "frequency" "ExportFrequency" NOT NULL,
    "hourUtc" INTEGER NOT NULL DEFAULT 6,
    "weekday" INTEGER,
    "emails" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "webhookUrl" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "nextRunAt" TIMESTAMP(3) NOT NULL,
    "lastRunAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScheduledExport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExportRun" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "scheduleId" TEXT,
    "kind" "ExportKind" NOT NULL,
    "videoId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'running',
    "rows" INTEGER NOT NULL DEFAULT 0,
    "fileKey" TEXT,
    "error" TEXT,
    "rangeFrom" TIMESTAMP(3),
    "rangeTo" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ExportRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ScheduledExport_enabled_nextRunAt_idx" ON "ScheduledExport"("enabled", "nextRunAt");

-- CreateIndex
CREATE INDEX "ScheduledExport_workspaceId_idx" ON "ScheduledExport"("workspaceId");

-- CreateIndex
CREATE INDEX "ExportRun_workspaceId_createdAt_idx" ON "ExportRun"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "ViewSession_workspaceId_startedAt_idx" ON "ViewSession"("workspaceId", "startedAt");

-- AddForeignKey
ALTER TABLE "ScheduledExport" ADD CONSTRAINT "ScheduledExport_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExportRun" ADD CONSTRAINT "ExportRun_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "ScheduledExport"("id") ON DELETE SET NULL ON UPDATE CASCADE;
