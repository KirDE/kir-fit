import type { Database } from "./database.js";

// Prisma 8 returns null for a write whose ownership/status filter no longer matches.
export async function required<T>(write: Promise<T | null>): Promise<T> {
  const row = await write;
  if (row === null)
    throw Object.assign(new Error("Not found"), { status: 404 });
  return row;
}

type Client = Pick<Database, "orm">;

// Even an archived plan means this programme has already been initialized.
export async function createStarterTemplateIfMissing({ orm }: Client, programId: string) {
  const templates = orm.public.WorkoutTemplate;
  if (await templates.where({ programId }).select("id").first()) return null;
  return templates.create({ programId, name: "Default" });
}

export const programs = ({ orm }: Client) =>
  orm.public.WorkoutProgram.include("dayAssignments", (days) =>
    days.orderBy((day) => day.weekday.asc()),
  ).include("templates", (templates) =>
    templates
      .where({ archived: false })
      .orderBy((t) => t.id.asc())
      .include("exercises", (exercises) =>
        exercises
          .orderBy((e) => e.sortOrder.asc())
          .include("exercise", (exercise) => exercise.include("images")),
      ),
  );

export const sessions = ({ orm }: Client) =>
  orm.public.WorkoutSession.include("template").include(
    "exercises",
    (exercises) =>
      exercises
        .orderBy((e) => e.sortOrder.asc())
        .include("exercise", (exercise) =>
          exercise
            .include("images", (images) =>
              images.orderBy((i) => i.sortOrder.asc()),
            )
            .include("machines"),
        )
        .include("machine")
        .include("sets", (sets) => sets.orderBy((s) => s.setNumber.asc())),
  );

export const nutritionEntries = ({ orm }: Client) =>
  orm.public.NutritionEntry.include("items", (items) =>
    items.orderBy((i) => i.sortOrder.asc()),
  )
    .include("photo")
    .include("analysis", (analysis) => analysis.include("clarifications"));
