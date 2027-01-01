DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "User" u
    JOIN "BodyWeightEntry" b ON b."userId" = u.id
    JOIN "WorkoutProgram" p ON p."userId" = u.id
    JOIN "WorkoutDayAssignment" d ON d."programId" = p.id
    JOIN "WorkoutTemplate" t ON t.id = d."templateId"
    JOIN "WorkoutSession" s ON s."templateId" = t.id
    WHERE u.id = 'existing' AND u."displayName" = 'Existing user' AND u."goalWeightKg" = 73.25
      AND u."passwordHash" IS NULL AND b.id = 'measurement' AND b.weight = 78.35
      AND b.notes = 'Initial entry' AND p."preferredWeekdays" = ARRAY[1]
      AND d.weekday = 1 AND t.name = 'Custom workout' AND s.id = 'workout'
      AND s."clientMutationId" = 'original-mutation'
  ) OR (SELECT count(*) FROM "WorkoutTemplate") <> 1
    OR NOT EXISTS (SELECT 1 FROM "_prisma_migrations" WHERE id = 'previous-migration')
  THEN
    RAISE EXCEPTION 'Fit data changed during adoption or repeated seed';
  END IF;
END $$;
