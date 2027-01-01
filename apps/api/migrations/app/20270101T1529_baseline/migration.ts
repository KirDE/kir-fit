#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/20d17939b49b5637864beb7de5ccbd1632e65f1a16cd7d0f8c72478480142f65/contract';
import endContract from '../../snapshots/20d17939b49b5637864beb7de5ccbd1632e65f1a16cd7d0f8c72478480142f65/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  checkExpression,
  col,
  fn,
  lit,
  primaryKey,
  sql,
} from '@prisma/orm-postgres/migration';

export default class M extends Migration<never, End> {
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createSchema({ schema: 'public' }),
      this.createTable({
        schema: 'public',
        table: 'Authenticator',
        columns: [
          col('counter', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8@1' } }),
          col('credentialBackedUp', 'bool', { notNull: true, codecRef: { codecId: 'pg/bool@1' } }),
          col('credentialDeviceType', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('credentialID', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('credentialPublicKey', 'bytea', {
            notNull: true,
            codecRef: { codecId: 'pg/bytea@1' },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('transports', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('userId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'], { name: 'Authenticator_pkey' })],
      }),
      this.createTable({
        schema: 'public',
        table: 'BodyWeightEntry',
        columns: [
          col('date', 'timestamp(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('notes', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('userId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('weight', 'numeric(6,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric-bignumber@1', typeParams: { precision: 6, scale: 2 } },
          }),
        ],
        constraints: [primaryKey(['id'], { name: 'BodyWeightEntry_pkey' })],
      }),
      this.createTable({
        schema: 'public',
        table: 'Exercise',
        columns: [
          col('archived', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('createdAt', 'timestamp(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('defaultIncrement', 'numeric(6,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric-bignumber@1', typeParams: { precision: 6, scale: 2 } },
          }),
          col('defaultRestSeconds', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('defaultSets', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('description', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('descriptionDe', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('descriptionRu', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('equipmentType', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('exerciseType', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('instructions', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('instructionsDe', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('instructionsRu', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('maxReps', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('minReps', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('nameDe', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('nameEn', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('nameRu', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('targetMuscles', 'text[]', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1', many: true },
          }),
          col('updatedAt', 'timestamp(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('userNotes', 'text', { codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'], { name: 'Exercise_pkey' })],
      }),
      this.createTable({
        schema: 'public',
        table: 'ExerciseImage',
        columns: [
          col('caption', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('exerciseId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('isPrimary', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('path', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('sortOrder', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
        ],
        constraints: [primaryKey(['id'], { name: 'ExerciseImage_pkey' })],
      }),
      this.createTable({
        schema: 'public',
        table: 'Machine',
        columns: [
          col('archived', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('availableWeights', 'numeric(65,30)[]', {
            notNull: true,
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 65, scale: 30 },
              many: true,
            },
          }),
          col('backrestSetting', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('exerciseId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('gym', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('images', 'text[]', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1', many: true },
          }),
          col('machineNumber', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('manufacturer', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('model', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('notes', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('seatSetting', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('userId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('weightIncrement', 'numeric(6,2)', {
            codecRef: { codecId: 'pg/numeric-bignumber@1', typeParams: { precision: 6, scale: 2 } },
          }),
        ],
        constraints: [primaryKey(['id'], { name: 'Machine_pkey' })],
      }),
      this.createTable({
        schema: 'public',
        table: 'NutritionAnalysis',
        columns: [
          col('analyzedAt', 'timestamp(3)', {
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('assumptions', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('createdAt', 'timestamp(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('entryId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('model', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('provider', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('schemaVersion', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('state', 'text', {
            notNull: true,
            default: lit('draft'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('uncertainty', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('updatedAt', 'timestamp(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
        ],
        constraints: [primaryKey(['id'], { name: 'NutritionAnalysis_pkey' })],
      }),
      this.createTable({
        schema: 'public',
        table: 'NutritionClarification',
        columns: [
          col('analysisId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('answer', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('answeredAt', 'timestamp(3)', {
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('createdAt', 'timestamp(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('options', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('question', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('questionKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('required', 'bool', {
            notNull: true,
            default: lit(true),
            codecRef: { codecId: 'pg/bool@1' },
          }),
        ],
        constraints: [primaryKey(['id'], { name: 'NutritionClarification_pkey' })],
      }),
      this.createTable({
        schema: 'public',
        table: 'NutritionEntry',
        columns: [
          col('calories', 'numeric(10,2)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 10, scale: 2 },
            },
          }),
          col('carbsGrams', 'numeric(10,2)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 10, scale: 2 },
            },
          }),
          col('consumedPercent', 'numeric(5,2)', {
            notNull: true,
            default: lit('100.00'),
            codecRef: { codecId: 'pg/numeric-bignumber@1', typeParams: { precision: 5, scale: 2 } },
          }),
          col('createdAt', 'timestamp(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('fatGrams', 'numeric(10,2)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 10, scale: 2 },
            },
          }),
          col('fiberGrams', 'numeric(10,2)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 10, scale: 2 },
            },
          }),
          col('fullCalories', 'numeric(10,2)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 10, scale: 2 },
            },
          }),
          col('fullCarbsGrams', 'numeric(10,2)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 10, scale: 2 },
            },
          }),
          col('fullFatGrams', 'numeric(10,2)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 10, scale: 2 },
            },
          }),
          col('fullFiberGrams', 'numeric(10,2)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 10, scale: 2 },
            },
          }),
          col('fullProteinGrams', 'numeric(10,2)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 10, scale: 2 },
            },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('mealType', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('occurredAt', 'timestamp(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('proteinGrams', 'numeric(10,2)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 10, scale: 2 },
            },
          }),
          col('title', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('updatedAt', 'timestamp(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('userId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id'], { name: 'NutritionEntry_pkey' }),
          checkExpression(
            'NutritionEntry_nutrients_check',
            sql`(("fullCalories" >= (0)::numeric) AND ("fullProteinGrams" >= (0)::numeric) AND ("fullFatGrams" >= (0)::numeric) AND ("fullCarbsGrams" >= (0)::numeric) AND ("fullFiberGrams" >= (0)::numeric) AND (calories >= (0)::numeric) AND ("proteinGrams" >= (0)::numeric) AND ("fatGrams" >= (0)::numeric) AND ("carbsGrams" >= (0)::numeric) AND ("fiberGrams" >= (0)::numeric))`,
          ),
          checkExpression(
            'NutritionEntry_percent_check',
            sql`(("consumedPercent" >= (0)::numeric) AND ("consumedPercent" <= (100)::numeric))`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'NutritionItem',
        columns: [
          col('amountGrams', 'numeric(10,2)', {
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 10, scale: 2 },
            },
          }),
          col('calories', 'numeric(10,2)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 10, scale: 2 },
            },
          }),
          col('carbsGrams', 'numeric(10,2)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 10, scale: 2 },
            },
          }),
          col('createdAt', 'timestamp(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('entryId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('fatGrams', 'numeric(10,2)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 10, scale: 2 },
            },
          }),
          col('fiberGrams', 'numeric(10,2)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 10, scale: 2 },
            },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('proteinGrams', 'numeric(10,2)', {
            notNull: true,
            codecRef: {
              codecId: 'pg/numeric-bignumber@1',
              typeParams: { precision: 10, scale: 2 },
            },
          }),
          col('sortOrder', 'int4', {
            notNull: true,
            default: lit(0),
            codecRef: { codecId: 'pg/int4@1' },
          }),
        ],
        constraints: [
          primaryKey(['id'], { name: 'NutritionItem_pkey' }),
          checkExpression(
            'NutritionItem_values_check',
            sql`((("amountGrams" IS NULL) OR ("amountGrams" >= (0)::numeric)) AND (calories >= (0)::numeric) AND ("proteinGrams" >= (0)::numeric) AND ("fatGrams" >= (0)::numeric) AND ("carbsGrams" >= (0)::numeric) AND ("fiberGrams" >= (0)::numeric))`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'NutritionPhoto',
        columns: [
          col('createdAt', 'timestamp(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('entryId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('height', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('mimeType', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('originalDeletedAt', 'timestamp(3)', {
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('sha256', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('sizeBytes', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('storageKey', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('thumbnailStorageKey', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('width', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [
          primaryKey(['id'], { name: 'NutritionPhoto_pkey' }),
          checkExpression('NutritionPhoto_size_check', sql`("sizeBytes" >= 0)`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'PasskeyChallenge',
        columns: [
          col('challenge', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamp(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('expiresAt', 'timestamp(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('purpose', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('userHandle', 'text', { codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'], { name: 'PasskeyChallenge_pkey' })],
      }),
      this.createTable({
        schema: 'public',
        table: 'User',
        columns: [
          col('createdAt', 'timestamp(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('displayName', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('email', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('goalWeightKg', 'numeric(6,2)', {
            codecRef: { codecId: 'pg/numeric-bignumber@1', typeParams: { precision: 6, scale: 2 } },
          }),
          col('googleSub', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('heightCm', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('manualProteinTargetGrams', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('passwordHash', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('proteinTargetMode', 'text', {
            notNull: true,
            default: lit('automatic'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('startingWeightKg', 'numeric(6,2)', {
            codecRef: { codecId: 'pg/numeric-bignumber@1', typeParams: { precision: 6, scale: 2 } },
          }),
          col('username', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [
          primaryKey(['id'], { name: 'User_pkey' }),
          checkExpression(
            'User_nutrition_values_check',
            sql`((("goalWeightKg" IS NULL) OR (("goalWeightKg" >= (30)::numeric) AND ("goalWeightKg" <= (500)::numeric))) AND (("manualProteinTargetGrams" IS NULL) OR (("manualProteinTargetGrams" >= 20) AND ("manualProteinTargetGrams" <= 400))))`,
          ),
          checkExpression(
            'User_proteinTargetMode_check',
            sql`("proteinTargetMode" = ANY (ARRAY['automatic'::text, 'manual'::text]))`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'WorkoutDayAssignment',
        columns: [
          col('programId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('templateId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('weekday', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [
          primaryKey(['programId', 'weekday'], { name: 'WorkoutDayAssignment_pkey' }),
          checkExpression(
            'WorkoutDayAssignment_weekday_check',
            sql`((weekday >= 0) AND (weekday <= 6))`,
          ),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'WorkoutExercise',
        columns: [
          col('customName', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('exerciseId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('exerciseNameSnapshot', 'text', {
            notNull: true,
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('increment', 'numeric(6,2)', {
            notNull: true,
            default: lit('2.50'),
            codecRef: { codecId: 'pg/numeric-bignumber@1', typeParams: { precision: 6, scale: 2 } },
          }),
          col('lastReps', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('lastRir', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('lastWeight', 'numeric(6,2)', {
            codecRef: { codecId: 'pg/numeric-bignumber@1', typeParams: { precision: 6, scale: 2 } },
          }),
          col('machineId', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('machineSettingsSnapshot', 'jsonb', { codecRef: { codecId: 'pg/jsonb@1' } }),
          col('maxReps', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('measurementUnit', 'text', {
            notNull: true,
            default: lit('kg'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('minReps', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('notes', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('plannedSets', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('restSeconds', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('sessionId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('sortOrder', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [primaryKey(['id'], { name: 'WorkoutExercise_pkey' })],
      }),
      this.createTable({
        schema: 'public',
        table: 'WorkoutProgram',
        columns: [
          col('active', 'bool', {
            notNull: true,
            default: lit(false),
            codecRef: { codecId: 'pg/bool@1' },
          }),
          col('createdAt', 'timestamp(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('preferredWeekdays', 'int4[]', {
            notNull: true,
            codecRef: { codecId: 'pg/int4@1', many: true },
          }),
          col('userId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'], { name: 'WorkoutProgram_pkey' })],
      }),
      this.createTable({
        schema: 'public',
        table: 'WorkoutSession',
        columns: [
          col('clientMutationId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('createdAt', 'timestamp(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('finishedAt', 'timestamp(3)', {
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('notes', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('startedAt', 'timestamp(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('status', 'text', {
            notNull: true,
            default: lit('active'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('templateId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('updatedAt', 'timestamp(3)', {
            notNull: true,
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('userId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'], { name: 'WorkoutSession_pkey' })],
      }),
      this.createTable({
        schema: 'public',
        table: 'WorkoutSet',
        columns: [
          col('clientMutationId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('completedAt', 'timestamp(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('reps', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('rir', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('setNumber', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('weight', 'numeric(6,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric-bignumber@1', typeParams: { precision: 6, scale: 2 } },
          }),
          col('workoutExerciseId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'], { name: 'WorkoutSet_pkey' })],
      }),
      this.createTable({
        schema: 'public',
        table: 'WorkoutTemplate',
        columns: [
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('orderChangedAt', 'timestamp(3)', {
            codecRef: { codecId: 'pg/timestamp-date@1', typeParams: { precision: 3 } },
          }),
          col('programId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'], { name: 'WorkoutTemplate_pkey' })],
      }),
      this.createTable({
        schema: 'public',
        table: 'WorkoutTemplateExercise',
        columns: [
          col('customName', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('exerciseId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('increment', 'numeric(6,2)', {
            notNull: true,
            codecRef: { codecId: 'pg/numeric-bignumber@1', typeParams: { precision: 6, scale: 2 } },
          }),
          col('lastReps', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('lastRir', 'int4', { codecRef: { codecId: 'pg/int4@1' } }),
          col('lastWeight', 'numeric(6,2)', {
            codecRef: { codecId: 'pg/numeric-bignumber@1', typeParams: { precision: 6, scale: 2 } },
          }),
          col('maxReps', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('measurementUnit', 'text', {
            notNull: true,
            default: lit('kg'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('minReps', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('notes', 'text', { codecRef: { codecId: 'pg/text@1' } }),
          col('restSeconds', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('sets', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('sortOrder', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('templateId', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'], { name: 'WorkoutTemplateExercise_pkey' })],
      }),
      this.addUnique({
        schema: 'public',
        table: 'BodyWeightEntry',
        constraint: 'BodyWeightEntry_userId_date_key',
        columns: ['userId', 'date'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'User',
        constraint: 'User_username_key',
        columns: ['username'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'WorkoutSession',
        constraint: 'WorkoutSession_clientMutationId_key',
        columns: ['clientMutationId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'WorkoutSet',
        constraint: 'WorkoutSet_clientMutationId_key',
        columns: ['clientMutationId'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'WorkoutSet',
        constraint: 'WorkoutSet_workoutExerciseId_setNumber_key',
        columns: ['workoutExerciseId', 'setNumber'],
      }),
      this.addUnique({
        schema: 'public',
        table: 'WorkoutTemplateExercise',
        constraint: 'WorkoutTemplateExercise_templateId_exerciseId_key',
        columns: ['templateId', 'exerciseId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'Authenticator',
        index: 'Authenticator_credentialID_key',
        columns: ['credentialID'],
        extras: { unique: true },
      }),
      this.createIndex({
        schema: 'public',
        table: 'NutritionAnalysis',
        index: 'NutritionAnalysis_entryId_key',
        columns: ['entryId'],
        extras: { unique: true },
      }),
      this.createIndex({
        schema: 'public',
        table: 'NutritionClarification',
        index: 'NutritionClarification_analysisId_idx',
        columns: ['analysisId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'NutritionEntry',
        index: 'NutritionEntry_userId_occurredAt_idx',
        columns: ['userId', 'occurredAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'NutritionItem',
        index: 'NutritionItem_entryId_sortOrder_idx',
        columns: ['entryId', 'sortOrder'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'NutritionPhoto',
        index: 'NutritionPhoto_entryId_key',
        columns: ['entryId'],
        extras: { unique: true },
      }),
      this.createIndex({
        schema: 'public',
        table: 'NutritionPhoto',
        index: 'NutritionPhoto_storageKey_key',
        columns: ['storageKey'],
        extras: { unique: true },
      }),
      this.createIndex({
        schema: 'public',
        table: 'PasskeyChallenge',
        index: 'PasskeyChallenge_expiresAt_idx',
        columns: ['expiresAt'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'User',
        index: 'User_email_key',
        columns: ['email'],
        extras: { unique: true },
      }),
      this.createIndex({
        schema: 'public',
        table: 'User',
        index: 'User_googleSub_key',
        columns: ['googleSub'],
        extras: { unique: true },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Authenticator',
        foreignKey: {
          name: 'Authenticator_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'cascade',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'BodyWeightEntry',
        foreignKey: {
          name: 'BodyWeightEntry_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'ExerciseImage',
        foreignKey: {
          name: 'ExerciseImage_exerciseId_fkey',
          columns: ['exerciseId'],
          references: { schema: 'public', table: 'Exercise', columns: ['id'] },
          onDelete: 'cascade',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Machine',
        foreignKey: {
          name: 'Machine_exerciseId_fkey',
          columns: ['exerciseId'],
          references: { schema: 'public', table: 'Exercise', columns: ['id'] },
          onDelete: 'restrict',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'Machine',
        foreignKey: {
          name: 'Machine_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'NutritionAnalysis',
        foreignKey: {
          name: 'NutritionAnalysis_entryId_fkey',
          columns: ['entryId'],
          references: { schema: 'public', table: 'NutritionEntry', columns: ['id'] },
          onDelete: 'cascade',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'NutritionClarification',
        foreignKey: {
          name: 'NutritionClarification_analysisId_fkey',
          columns: ['analysisId'],
          references: { schema: 'public', table: 'NutritionAnalysis', columns: ['id'] },
          onDelete: 'cascade',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'NutritionEntry',
        foreignKey: {
          name: 'NutritionEntry_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'cascade',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'NutritionItem',
        foreignKey: {
          name: 'NutritionItem_entryId_fkey',
          columns: ['entryId'],
          references: { schema: 'public', table: 'NutritionEntry', columns: ['id'] },
          onDelete: 'cascade',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'NutritionPhoto',
        foreignKey: {
          name: 'NutritionPhoto_entryId_fkey',
          columns: ['entryId'],
          references: { schema: 'public', table: 'NutritionEntry', columns: ['id'] },
          onDelete: 'cascade',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'WorkoutDayAssignment',
        foreignKey: {
          name: 'WorkoutDayAssignment_programId_fkey',
          columns: ['programId'],
          references: { schema: 'public', table: 'WorkoutProgram', columns: ['id'] },
          onDelete: 'cascade',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'WorkoutDayAssignment',
        foreignKey: {
          name: 'WorkoutDayAssignment_templateId_fkey',
          columns: ['templateId'],
          references: { schema: 'public', table: 'WorkoutTemplate', columns: ['id'] },
          onDelete: 'restrict',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'WorkoutExercise',
        foreignKey: {
          name: 'WorkoutExercise_exerciseId_fkey',
          columns: ['exerciseId'],
          references: { schema: 'public', table: 'Exercise', columns: ['id'] },
          onDelete: 'restrict',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'WorkoutExercise',
        foreignKey: {
          name: 'WorkoutExercise_machineId_fkey',
          columns: ['machineId'],
          references: { schema: 'public', table: 'Machine', columns: ['id'] },
          onDelete: 'setNull',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'WorkoutExercise',
        foreignKey: {
          name: 'WorkoutExercise_sessionId_fkey',
          columns: ['sessionId'],
          references: { schema: 'public', table: 'WorkoutSession', columns: ['id'] },
          onDelete: 'cascade',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'WorkoutProgram',
        foreignKey: {
          name: 'WorkoutProgram_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'WorkoutSession',
        foreignKey: {
          name: 'WorkoutSession_templateId_fkey',
          columns: ['templateId'],
          references: { schema: 'public', table: 'WorkoutTemplate', columns: ['id'] },
          onDelete: 'restrict',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'WorkoutSession',
        foreignKey: {
          name: 'WorkoutSession_userId_fkey',
          columns: ['userId'],
          references: { schema: 'public', table: 'User', columns: ['id'] },
          onDelete: 'restrict',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'WorkoutSet',
        foreignKey: {
          name: 'WorkoutSet_workoutExerciseId_fkey',
          columns: ['workoutExerciseId'],
          references: { schema: 'public', table: 'WorkoutExercise', columns: ['id'] },
          onDelete: 'cascade',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'WorkoutTemplate',
        foreignKey: {
          name: 'WorkoutTemplate_programId_fkey',
          columns: ['programId'],
          references: { schema: 'public', table: 'WorkoutProgram', columns: ['id'] },
          onDelete: 'cascade',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'WorkoutTemplateExercise',
        foreignKey: {
          name: 'WorkoutTemplateExercise_exerciseId_fkey',
          columns: ['exerciseId'],
          references: { schema: 'public', table: 'Exercise', columns: ['id'] },
          onDelete: 'restrict',
          onUpdate: 'cascade',
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'WorkoutTemplateExercise',
        foreignKey: {
          name: 'WorkoutTemplateExercise_templateId_fkey',
          columns: ['templateId'],
          references: { schema: 'public', table: 'WorkoutTemplate', columns: ['id'] },
          onDelete: 'cascade',
          onUpdate: 'cascade',
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
