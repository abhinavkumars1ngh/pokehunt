-- AlterTable: Support two independent gym leaders per Gym (leaderId + coLeaderId)
ALTER TABLE "Gym" ADD COLUMN IF NOT EXISTS "coLeaderId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Gym_coLeaderId_key" ON "Gym"("coLeaderId");

-- AlterTable: Scope GymTeam uniqueness per (gymId, leaderId, difficulty) so both leaders of a gym have independent Easy/Medium/Hard teams
DROP INDEX IF EXISTS "GymTeam_gymId_difficulty_key";
CREATE UNIQUE INDEX IF NOT EXISTS "GymTeam_gymId_leaderId_difficulty_key" ON "GymTeam"("gymId", "leaderId", "difficulty");
