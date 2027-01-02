import type { Express, Request, RequestHandler, Response } from "express";
import type { Database } from "./database.js";
import { BigNumber } from "@prisma/orm-postgres/runtime";
import { programs, required } from "./queries.js";
import { loadSettings } from "./exercise-load.js";
import { z } from "zod";

const exercisesSchema = z
  .array(
    z
      .object({
        exerciseId: z.string().min(1),
        sets: z.number().int().min(1).max(20),
        minReps: z.number().int().min(1).max(100),
        maxReps: z.number().int().min(1).max(100),
        restSeconds: z.number().int().min(30).max(600),
        increment: z.number().positive().max(100),
        measurementUnit: z.enum(["kg", "units"]).optional(),
      })
      .refine((e) => e.minReps <= e.maxReps)
      .transform((e) => ({ ...e, ...loadSettings(e.exerciseId, e.increment, e.measurementUnit) })),
  )
  .min(1)
  .max(50)
  .refine(
    (items) => new Set(items.map((e) => e.exerciseId)).size === items.length,
  );
const planSchema = z.object({
  name: z.string().trim().min(1).max(80),
  exercises: exercisesSchema,
});
const assignmentsSchema = z
  .array(
    z.object({
      weekday: z.number().int().min(0).max(6),
      templateId: z.string().min(1),
    }),
  )
  .min(1)
  .max(7)
  .refine(
    (items) => new Set(items.map((day) => day.weekday)).size === items.length,
  );
export const serializeProgram = (program: any) => ({
  preferredWeekdays: program.preferredWeekdays,
  assignments: program.dayAssignments,
  templates: program.templates.map((template: any) => ({
    ...template,
    exercises: template.exercises.map((entry: any) => ({
      ...entry,
      increment: Number(entry.increment),
    })),
  })),
});

export function registerWorkoutPlanRoutes(
  app: Express,
  db: Database,
  auth: RequestHandler,
  asyncRoute: (
    fn: (req: Request, res: Response) => Promise<any>,
  ) => RequestHandler,
  userId: (req: Request) => string,
) {
  const programFor = (uid: string) =>
    programs(db).where({ userId: uid, active: true }).firstOrThrow();
  app.get(
    "/api/settings/program",
    auth,
    asyncRoute(async (req, res) =>
      res.json(serializeProgram(await programFor(userId(req)))),
    ),
  );
  app.delete(
    "/api/settings/workouts/:id",
    auth,
    asyncRoute(async (req, res) => {
      const uid = userId(req);
      const templateId = String(req.params.id);
      const updated = await db.transaction(async (tx) => {
        // Serialize with schedule edits and plan creation, including name reuse.
        const program = await tx.orm.public.WorkoutProgram.where({ userId: uid, active: true })
          .forUpdate().firstOrThrow();
        const programId = program.id;
        await required(tx.orm.public.WorkoutTemplate.where({
          id: templateId, programId, archived: false,
        }).updateFirst({ archived: true }));
        await tx.orm.public.WorkoutDayAssignment.where({ programId, templateId }).deleteAndCount();
        const remaining = await tx.orm.public.WorkoutDayAssignment.where({ programId })
          .orderBy((day) => day.weekday.asc()).select("weekday").all();
        return required(programs(tx).where({ id: programId }).updateFirst({
          preferredWeekdays: remaining.map((day) => day.weekday),
        }));
      });
      res.json(serializeProgram(updated));
    }),
  );
  app.patch(
    "/api/settings/program",
    auth,
    asyncRoute(async (req, res) => {
      const body = z
        .object({
          assignments: assignmentsSchema.optional(),
          preferredWeekdays: z
            .array(z.number().int().min(0).max(6))
            .min(1)
            .max(7)
            .refine((days) => new Set(days).size === days.length)
            .optional(),
        })
        .refine((value) => !!value.assignments || !!value.preferredWeekdays)
        .parse(req.body);
      const program = await programFor(userId(req));
      const updated = await db.transaction(async (tx) => {
        await tx.orm.public.WorkoutProgram.where({ id: program.id })
          .forUpdate()
          .firstOrThrow();
        const current = await programs(tx)
          .where({ id: program.id })
          .firstOrThrow();
        const fallback =
          current.templates.find((t) => t.name === "Default") ||
          current.templates[0];
        const assignments =
          body.assignments ||
          body.preferredWeekdays!.map((weekday) => ({
            weekday,
            templateId:
              current.dayAssignments.find((day) => day.weekday === weekday)
                ?.templateId || fallback?.id,
          }));
        if (
          !assignments.every((day) =>
            current.templates.some(
              (template) => template.id === day.templateId,
            ),
          )
        )
          throw Object.assign(
            new Error("Choose a workout from your programme"),
            { status: 400 },
          );
        await tx.orm.public.WorkoutDayAssignment.where({
          programId: program.id,
        }).deleteAndCount();
        await tx.orm.public.WorkoutDayAssignment.createAll(
          assignments.map((day) => ({
            programId: program.id,
            weekday: day.weekday,
            templateId: day.templateId!,
          })),
        );
        return required(
          programs(tx)
            .where({ id: program.id })
            .updateFirst({
              preferredWeekdays: assignments.map((day) => day.weekday).sort(),
            }),
        );
      });
      res.json(serializeProgram(updated));
    }),
  );
  for (const method of ["post", "patch"] as const)
    app[method](
      method === "post"
        ? "/api/settings/workouts"
        : "/api/settings/workouts/:id",
      auth,
      asyncRoute(async (req, res) => {
        const body = planSchema.parse(req.body);
        const program = await programFor(userId(req));
        const updated = await db.transaction(async (tx) => {
          await tx.orm.public.WorkoutProgram.where({ id: program.id })
            .forUpdate()
            .firstOrThrow();
          const current =
            method === "patch"
              ? await tx.orm.public.WorkoutTemplate.where({
                  id: String(req.params.id),
                  programId: program.id,
                  archived: false,
                })
                  .include("exercises", (q) =>
                    q.orderBy((r) => r.sortOrder.asc()).select("exerciseId"),
                  )
                  .firstOrThrow()
              : null;
          const duplicate = await tx
            .query(
              tx.raw.sql`
        SELECT id FROM "public"."WorkoutTemplate"
        WHERE "programId" = ${program.id} AND lower(name) = lower(${body.name})
          AND NOT "archived"
          AND id <> ${current?.id ?? ""} LIMIT 1
      `
                .returnsRow({ id: "pg/text@1" })
                .build(),
            )
            .first();
          if (duplicate)
            throw Object.assign(
              new Error("A workout with this name already exists"),
              { status: 409 },
            );
          const ids = body.exercises.map((entry) => entry.exerciseId);
          if (
            (await tx.orm.public.Exercise.where({ archived: false })
              .where((r) => r.id.in(ids))
              .aggregate((a) => ({ total: a.count() }))
              .then((r) => r.total)) !== ids.length
          )
            throw Object.assign(new Error("Unknown or archived equipment"), {
              status: 400,
            });
          const orderChanged =
            current &&
            (current.exercises.length !== ids.length ||
              current.exercises.some(
                (entry, index) => entry.exerciseId !== ids[index],
              ));
          const template = current
            ? await required(
                tx.orm.public.WorkoutTemplate.where({
                  id: current.id,
                }).updateFirst({
                  name: body.name,
                  ...(orderChanged ? { orderChangedAt: new Date() } : {}),
                }),
              )
            : await tx.orm.public.WorkoutTemplate.create({
                programId: program.id,
                name: body.name,
              });
          await tx.orm.public.WorkoutTemplateExercise.where({
            templateId: template.id,
          })
            .where((r) => r.exerciseId.notIn(ids))
            .deleteAndCount();
          for (let i = 0; i < body.exercises.length; i++) {
            const entry = body.exercises[i];
            const data = {
              ...entry,
              increment: new BigNumber(entry.increment),
              sortOrder: i + 1,
            };
            await tx.orm.public.WorkoutTemplateExercise.upsert({
              conflictOn: ["templateId", "exerciseId"],
              create: { templateId: template.id, ...data },
              update: data,
            });
          }
          return programs(tx).where({ id: program.id }).firstOrThrow();
        });
        res
          .status(method === "post" ? 201 : 200)
          .json(serializeProgram(updated));
      }),
    );
}
