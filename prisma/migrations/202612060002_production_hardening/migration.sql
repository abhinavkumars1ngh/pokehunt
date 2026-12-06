-- AlterTable Team
ALTER TABLE "Team"
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;

-- AlterTable Battle
ALTER TABLE "Battle"
  ADD COLUMN "simulatorVersion" TEXT NOT NULL DEFAULT 'pokemon-showdown@0.11.11',
  ADD COLUMN "prngSeed" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
  ADD COLUMN "inputLog" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "stateRevision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "turn" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "fencingToken" INTEGER NOT NULL DEFAULT 0;

-- AlterTable BattleEvent
ALTER TABLE "BattleEvent"
  ADD COLUMN "seq" INTEGER NOT NULL DEFAULT 0;

-- CreateTable BattleAction
CREATE TABLE "BattleAction" (
  "id" SERIAL NOT NULL,
  "battleId" TEXT NOT NULL,
  "slot" TEXT NOT NULL,
  "rqid" INTEGER NOT NULL,
  "choice" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BattleAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable IdempotencyRecord
CREATE TABLE "IdempotencyRecord" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "statusCode" INTEGER NOT NULL DEFAULT 200,
  "response" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "IdempotencyRecord_pkey" PRIMARY KEY ("id")
);

-- ForeignKey BattleAction -> Battle
ALTER TABLE "BattleAction"
  ADD CONSTRAINT "BattleAction_battleId_fkey"
  FOREIGN KEY ("battleId") REFERENCES "Battle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Indexes & Uniqueness
CREATE UNIQUE INDEX "BattleAction_battleId_slot_rqid_key" ON "BattleAction"("battleId", "slot", "rqid");
CREATE INDEX "BattleAction_battleId_id_idx" ON "BattleAction"("battleId", "id");
CREATE UNIQUE INDEX "IdempotencyRecord_userId_operation_key_key" ON "IdempotencyRecord"("userId", "operation", "key");
CREATE INDEX "IdempotencyRecord_expiresAt_idx" ON "IdempotencyRecord"("expiresAt");
CREATE INDEX "Capture_userId_speciesId_idx" ON "Capture"("userId", "speciesId");
CREATE INDEX "Team_userId_active_idx" ON "Team"("userId", "active");
CREATE INDEX "Challenge_gymId_status_createdAt_idx" ON "Challenge"("gymId", "status", "createdAt");
CREATE INDEX "Battle_trainerId_status_idx" ON "Battle"("trainerId", "status");
CREATE INDEX "Battle_leaderId_status_idx" ON "Battle"("leaderId", "status");
CREATE INDEX "BattleEvent_battleId_slot_seq_idx" ON "BattleEvent"("battleId", "slot", "seq");
CREATE INDEX "RateBucket_expiresAt_idx" ON "RateBucket"("expiresAt");

-- Partial unique indexes for authoritative battle invariants
CREATE UNIQUE INDEX "BattleEvent_unique_seq_idx"
  ON "BattleEvent"("battleId", "slot", "seq")
  WHERE "seq" > 0;

-- Check constraints for data integrity
ALTER TABLE "Event"
  ADD CONSTRAINT "Event_team_size_chk"
  CHECK ("minTeam" >= 1 AND "maxTeam" <= 6 AND "minTeam" <= "maxTeam");

ALTER TABLE "Event"
  ADD CONSTRAINT "Event_level_cap_chk"
  CHECK ("levelCap" >= 1 AND "levelCap" <= 100);

ALTER TABLE "Encounter"
  ADD CONSTRAINT "Encounter_claims_nonneg_chk"
  CHECK ("claims" >= 0 AND ("maxClaims" IS NULL OR "claims" <= "maxClaims"));

CREATE UNIQUE INDEX "Battle_one_active_per_leader_idx"
  ON "Battle"("leaderId")
  WHERE "status" IN ('QUEUED', 'ACTIVE');

CREATE UNIQUE INDEX "Battle_one_active_per_trainer_idx"
  ON "Battle"("trainerId")
  WHERE "status" IN ('QUEUED', 'ACTIVE');
