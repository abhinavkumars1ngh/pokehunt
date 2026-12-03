ALTER TABLE "Encounter" ADD COLUMN "randomPool" BOOLEAN NOT NULL DEFAULT false;
UPDATE "Encounter" SET "randomPool" = true WHERE "eventId" = 'campus' AND "createdBy" = 'organizer-request' AND location IN ('Station 01','Station 02','Station 03','Station 04','Station 05','Station 06');
UPDATE "Challenge" SET status = 'DECLINED' WHERE status = 'PENDING';
