-- AlterTable
ALTER TABLE "Event"
  ADD COLUMN "generation" INTEGER NOT NULL DEFAULT 9,
  ADD COLUMN "battleFormat" TEXT NOT NULL DEFAULT 'gen9ou',
  ADD COLUMN "levelCap" INTEGER NOT NULL DEFAULT 50,
  ADD COLUMN "bannedPokemon" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "bannedMoves" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "restrictedAbilities" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "restrictedItems" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "permittedMethods" TEXT[] DEFAULT ARRAY['level-up', 'tm', 'egg', 'tutor', 'evolution', 'form', 'event']::TEXT[],
  ADD COLUMN "movesetCustomizationEnabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "enforceOfficialLearnsets" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "campusFreeLearnset" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "customRulesNote" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "Capture"
  ADD COLUMN "moves" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "ability" TEXT,
  ADD COLUMN "movesetVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "movesetUpdatedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Gym"
  ADD COLUMN "customMovesets" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "teamVersion" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Battle"
  ADD COLUMN "battleFormat" TEXT NOT NULL DEFAULT 'gen9ou',
  ADD COLUMN "rulesSnapshot" JSONB;
