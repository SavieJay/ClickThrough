-- AlterTable
ALTER TABLE "Video" ADD COLUMN     "mimeType" TEXT,
ADD COLUMN     "sizeBytes" BIGINT,
ADD COLUMN     "uploadId" TEXT;
