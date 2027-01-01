-- Synthetic records in the disposable upgrade database, before Prisma 8 adoption.
CREATE TABLE "_prisma_migrations" (id text PRIMARY KEY);
INSERT INTO "_prisma_migrations" VALUES ('previous-migration');
INSERT INTO "User" (id, username, "displayName", "goalWeightKg")
VALUES ('existing', 'upgrade-test', 'Existing user', 73.25);
INSERT INTO "BodyWeightEntry" (id, "userId", date, weight, notes)
VALUES ('measurement', 'existing', '2026-09-10 12:00:00', 78.35, 'Initial entry');
INSERT INTO "WorkoutProgram" (id, "userId", name, active, "preferredWeekdays")
VALUES ('program', 'existing', 'Full Body 3× weekly', true, ARRAY[1]);
INSERT INTO "WorkoutTemplate" (id, "programId", name)
VALUES ('template', 'program', 'Custom workout');
INSERT INTO "WorkoutDayAssignment" VALUES ('program', 1, 'template');
INSERT INTO "WorkoutSession" (id, "userId", "templateId", status, "clientMutationId", "updatedAt")
VALUES ('workout', 'existing', 'template', 'completed', 'original-mutation', now());
