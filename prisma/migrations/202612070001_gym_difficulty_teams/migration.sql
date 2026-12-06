-- CreateEnum
CREATE TYPE "AcquisitionSource" AS ENUM ('QR_CAPTURE', 'ADMIN_ALLOCATION');

-- CreateEnum
CREATE TYPE "GymDifficulty" AS ENUM ('EASY', 'MEDIUM', 'HARD');

-- AlterTable EventPokemon
ALTER TABLE "EventPokemon"
  ADD COLUMN "gymCategory" TEXT NOT NULL DEFAULT '';

-- AlterTable Capture
ALTER TABLE "Capture"
  ADD COLUMN "source" "AcquisitionSource" NOT NULL DEFAULT 'QR_CAPTURE',
  ADD COLUMN "allocatedBy" TEXT,
  ADD COLUMN "allocationId" TEXT,
  ADD COLUMN "revokedAt" TIMESTAMP(3);

-- AlterTable Gym
ALTER TABLE "Gym"
  ADD COLUMN "defaultDifficulty" "GymDifficulty" NOT NULL DEFAULT 'MEDIUM';

-- AlterTable Battle
ALTER TABLE "Battle"
  ADD COLUMN "difficulty" "GymDifficulty";

-- CreateTable PokemonAllocation
CREATE TABLE "PokemonAllocation" (
  "id" TEXT NOT NULL,
  "operationId" TEXT NOT NULL,
  "adminId" TEXT NOT NULL,
  "leaderId" TEXT NOT NULL,
  "speciesId" TEXT NOT NULL,
  "captureId" TEXT,
  "action" TEXT NOT NULL DEFAULT 'GRANT',
  "reason" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PokemonAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable GymTeam
CREATE TABLE "GymTeam" (
  "id" TEXT NOT NULL,
  "gymId" TEXT NOT NULL,
  "leaderId" TEXT NOT NULL,
  "difficulty" "GymDifficulty" NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 0,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GymTeam_pkey" PRIMARY KEY ("id")
);

-- CreateTable GymTeamMember
CREATE TABLE "GymTeamMember" (
  "id" TEXT NOT NULL,
  "gymTeamId" TEXT NOT NULL,
  "captureId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "moves" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "ability" TEXT,
  "set" JSONB NOT NULL,
  CONSTRAINT "GymTeamMember_pkey" PRIMARY KEY ("id")
);

-- ForeignKeys
ALTER TABLE "GymTeam"
  ADD CONSTRAINT "GymTeam_gymId_fkey"
  FOREIGN KEY ("gymId") REFERENCES "Gym"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "GymTeamMember"
  ADD CONSTRAINT "GymTeamMember_gymTeamId_fkey"
  FOREIGN KEY ("gymTeamId") REFERENCES "GymTeam"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "GymTeamMember"
  ADD CONSTRAINT "GymTeamMember_captureId_fkey"
  FOREIGN KEY ("captureId") REFERENCES "Capture"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Indexes & Uniqueness
CREATE INDEX "EventPokemon_eventId_gymCategory_idx" ON "EventPokemon"("eventId", "gymCategory");
CREATE UNIQUE INDEX "Capture_userId_speciesId_allocationId_key" ON "Capture"("userId", "speciesId", "allocationId");
CREATE UNIQUE INDEX "PokemonAllocation_operationId_leaderId_speciesId_action_key" ON "PokemonAllocation"("operationId", "leaderId", "speciesId", "action");
CREATE INDEX "PokemonAllocation_leaderId_createdAt_idx" ON "PokemonAllocation"("leaderId", "createdAt");
CREATE UNIQUE INDEX "GymTeam_gymId_difficulty_key" ON "GymTeam"("gymId", "difficulty");
CREATE INDEX "GymTeam_leaderId_difficulty_idx" ON "GymTeam"("leaderId", "difficulty");
CREATE UNIQUE INDEX "GymTeamMember_gymTeamId_position_key" ON "GymTeamMember"("gymTeamId", "position");
CREATE UNIQUE INDEX "GymTeamMember_gymTeamId_captureId_key" ON "GymTeamMember"("gymTeamId", "captureId");
