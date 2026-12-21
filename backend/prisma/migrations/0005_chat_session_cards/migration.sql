-- CreateEnum
CREATE TYPE "ChatMessageType" AS ENUM ('TEXT', 'SESSION_CARD');

-- AlterTable
ALTER TABLE "ChatMessage"
ADD COLUMN "messageType" "ChatMessageType" NOT NULL DEFAULT 'TEXT',
ADD COLUMN "sessionId" UUID,
ADD COLUMN "metadata" JSONB;

-- CreateIndex
CREATE INDEX "ChatMessage_sessionId_idx" ON "ChatMessage"("sessionId");

-- AddForeignKey
ALTER TABLE "ChatMessage"
ADD CONSTRAINT "ChatMessage_sessionId_fkey"
FOREIGN KEY ("sessionId") REFERENCES "TutoringSession"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
