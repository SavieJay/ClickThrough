/*
  Warnings:

  - The primary key for the `IdempotencyKey` table will be changed. If it partially fails, the table could be left without primary key constraint.
  - You are about to drop the column `key` on the `IdempotencyKey` table. All the data in the column will be lost.
  - Added the required column `expiresAt` to the `IdempotencyKey` table without a default value. This is not possible if the table is not empty.
  - Added the required column `id` to the `IdempotencyKey` table without a default value. This is not possible if the table is not empty.
  - Added the required column `requestHash` to the `IdempotencyKey` table without a default value. This is not possible if the table is not empty.
  - Added the required column `updatedAt` to the `Webhook` table without a default value. This is not possible if the table is not empty.
  - Added the required column `eventId` to the `WebhookDelivery` table without a default value. This is not possible if the table is not empty.

*/
-- Idempotency records are short-lived; the old shape is not migrated.
DELETE FROM "IdempotencyKey";

-- DropIndex
DROP INDEX "IdempotencyKey_createdAt_idx";

-- AlterTable
ALTER TABLE "IdempotencyKey" DROP CONSTRAINT "IdempotencyKey_pkey",
DROP COLUMN "key",
ADD COLUMN     "expiresAt" TIMESTAMP(3) NOT NULL,
ADD COLUMN     "id" TEXT NOT NULL,
ADD COLUMN     "requestHash" TEXT NOT NULL,
ADD COLUMN     "state" TEXT NOT NULL DEFAULT 'in_flight',
ALTER COLUMN "workspaceId" DROP NOT NULL,
ALTER COLUMN "statusCode" DROP NOT NULL,
ALTER COLUMN "responseBody" DROP NOT NULL,
ADD CONSTRAINT "IdempotencyKey_pkey" PRIMARY KEY ("id");

-- AlterTable
ALTER TABLE "Integration" ADD COLUMN     "lastError" TEXT,
ADD COLUMN     "lastSyncAt" TIMESTAMP(3),
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'connected';

-- AlterTable
ALTER TABLE "Webhook" ADD COLUMN     "createdById" TEXT,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "disabledReason" TEXT,
ADD COLUMN     "failureStreak" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'api',
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "WebhookDelivery" ADD COLUMN     "durationMs" INTEGER,
ADD COLUMN     "error" TEXT,
ADD COLUMN     "eventId" TEXT,
ADD COLUMN     "lastAttemptAt" TIMESTAMP(3),
ADD COLUMN     "replayOfId" TEXT;
UPDATE "WebhookDelivery" SET "eventId" = id WHERE "eventId" IS NULL;
ALTER TABLE "WebhookDelivery" ALTER COLUMN "eventId" SET NOT NULL;

-- CreateTable
CREATE TABLE "IntegrationLog" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntegrationLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IntegrationLog_integrationId_createdAt_idx" ON "IntegrationLog"("integrationId", "createdAt");

-- CreateIndex
CREATE INDEX "IdempotencyKey_expiresAt_idx" ON "IdempotencyKey"("expiresAt");

-- CreateIndex
CREATE INDEX "WebhookDelivery_workspaceId_createdAt_idx" ON "WebhookDelivery"("workspaceId", "createdAt");

-- AddForeignKey
ALTER TABLE "IntegrationLog" ADD CONSTRAINT "IntegrationLog_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "Integration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Only needed to backfill existing rows.
ALTER TABLE "Webhook" ALTER COLUMN "updatedAt" DROP DEFAULT;
