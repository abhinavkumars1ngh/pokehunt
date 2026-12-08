-- Non-destructive migration: Official Gyms, Sub Leaders, Team Rocket & Gym-Scoped Allocations
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'SUB_LEADER';
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'TEAM_ROCKET_MEMBER';

DO $$ BEGIN
  CREATE TYPE "EstablishmentCategory" AS ENUM ('OFFICIAL_GYM', 'TEAM_ROCKET', 'LEGACY');
EXCEPTION WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
  CREATE TYPE "OfficialGymCode" AS ENUM ('FIRE', 'WATER', 'GROUND', 'GRASS', 'PSYCHIC', 'DRAGON', 'DARK', 'NORMAL');
EXCEPTION WHEN duplicate_object THEN null;
END $$;

ALTER TABLE "Gym"
  ADD COLUMN IF NOT EXISTS "category" "EstablishmentCategory" NOT NULL DEFAULT 'LEGACY',
  ADD COLUMN IF NOT EXISTS "officialCode" "OfficialGymCode",
  ADD COLUMN IF NOT EXISTS "leader1Available" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "leader2Available" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS "Gym_officialCode_key" ON "Gym"("officialCode");
CREATE INDEX IF NOT EXISTS "Gym_category_deletedAt_idx" ON "Gym"("category", "deletedAt");

ALTER TABLE "Battle"
  ADD COLUMN IF NOT EXISTS "establishmentCategory" "EstablishmentCategory",
  ADD COLUMN IF NOT EXISTS "officialGymCode" "OfficialGymCode",
  ADD COLUMN IF NOT EXISTS "representativeRole" "Role",
  ADD COLUMN IF NOT EXISTS "leaderPosition" INTEGER,
  ADD COLUMN IF NOT EXISTS "teamVersion" INTEGER;

-- Guarantee at DB level that each official gym leader position (1 or 2) has at most one active battle at a time
CREATE UNIQUE INDEX IF NOT EXISTS "active_battle_gym_position"
  ON "Battle"("gymId", "leaderPosition")
  WHERE "status" IN ('QUEUED', 'ACTIVE') AND "leaderPosition" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "GymPokemonAllocation" (
  "id" TEXT NOT NULL,
  "gymId" TEXT NOT NULL,
  "speciesId" TEXT NOT NULL,
  "allocatedBy" TEXT NOT NULL,
  "reason" TEXT NOT NULL DEFAULT '',
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "GymPokemonAllocation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GymPokemonAllocation_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES "Gym"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "GymPokemonAllocation_speciesId_fkey" FOREIGN KEY ("speciesId") REFERENCES "Species"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "GymPokemonAllocation_gymId_speciesId_key" ON "GymPokemonAllocation"("gymId", "speciesId");
CREATE INDEX IF NOT EXISTS "GymPokemonAllocation_gymId_revokedAt_idx" ON "GymPokemonAllocation"("gymId", "revokedAt");

CREATE TABLE IF NOT EXISTS "OfficialGymTeam" (
  "id" TEXT NOT NULL,
  "gymId" TEXT NOT NULL,
  "difficulty" "GymDifficulty" NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 0,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OfficialGymTeam_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OfficialGymTeam_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES "Gym"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "OfficialGymTeam_gymId_difficulty_key" ON "OfficialGymTeam"("gymId", "difficulty");

CREATE TABLE IF NOT EXISTS "OfficialGymTeamSlot" (
  "id" TEXT NOT NULL,
  "gymTeamId" TEXT NOT NULL,
  "allocationId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "moves" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "ability" TEXT,
  "set" JSONB NOT NULL,
  CONSTRAINT "OfficialGymTeamSlot_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OfficialGymTeamSlot_gymTeamId_fkey" FOREIGN KEY ("gymTeamId") REFERENCES "OfficialGymTeam"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "OfficialGymTeamSlot_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "GymPokemonAllocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "OfficialGymTeamSlot_gymTeamId_position_key" ON "OfficialGymTeamSlot"("gymTeamId", "position");
CREATE UNIQUE INDEX IF NOT EXISTS "OfficialGymTeamSlot_gymTeamId_allocationId_key" ON "OfficialGymTeamSlot"("gymTeamId", "allocationId");

CREATE TABLE IF NOT EXISTS "SubLeaderAssignment" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "gymId" TEXT NOT NULL,
  "position" INTEGER,
  "status" TEXT NOT NULL DEFAULT 'ELIGIBLE',
  "activatedBy" TEXT,
  "activatedAt" TIMESTAMP(3),
  "endedAt" TIMESTAMP(3),
  "reason" TEXT NOT NULL DEFAULT '',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SubLeaderAssignment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SubLeaderAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SubLeaderAssignment_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES "Gym"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "SubLeaderAssignment_userId_status_idx" ON "SubLeaderAssignment"("userId", "status");
CREATE INDEX IF NOT EXISTS "SubLeaderAssignment_gymId_status_position_idx" ON "SubLeaderAssignment"("gymId", "status", "position");
CREATE UNIQUE INDEX IF NOT EXISTS "sub_active_gym_pos"
  ON "SubLeaderAssignment"("gymId", "position")
  WHERE "status" = 'ACTIVE' AND "position" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "sub_active_user"
  ON "SubLeaderAssignment"("userId")
  WHERE "status" = 'ACTIVE';

CREATE TABLE IF NOT EXISTS "TeamRocketMembership" (
  "id" TEXT NOT NULL,
  "gymId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "assignedBy" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TeamRocketMembership_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TeamRocketMembership_gymId_fkey" FOREIGN KEY ("gymId") REFERENCES "Gym"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TeamRocketMembership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "TeamRocketMembership_gymId_userId_key" ON "TeamRocketMembership"("gymId", "userId");
CREATE INDEX IF NOT EXISTS "TeamRocketMembership_userId_active_idx" ON "TeamRocketMembership"("userId", "active");
