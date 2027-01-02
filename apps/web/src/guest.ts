import catalog from "../../api/prisma/exercise-catalog.json";
import { catalogImage, hasCatalogImage } from "../../api/prisma/catalog";
import { isXpress, loadSettings, usesXpressLevels, validXpressLevel } from "../../api/src/exercise-load";
import { analogueIds } from "../../api/src/analogues";
import { exportWorkout } from "../../api/src/history-export";
const STORAGE = "kirfit_guest_data_v1";
const copy = (x: any) => structuredClone(x);
const exercises = [
  [
    "leg-press",
    "Seated Leg Press",
    "Beinpresse sitzend",
    "A seated machine with a weighted platform pushed away with both legs.",
    "Sitzende Maschine mit einer Gewichtsplattform, die mit beiden Beinen weggedrückt wird.",
    3,
    10,
    12,
    120,
    2.5,
  ],
  [
    "chest-press",
    "Chest Press",
    "Brustpresse",
    "A seated machine with handles at chest height that press forward.",
    "Sitzende Maschine, deren Griffe auf Brusthöhe nach vorne gedrückt werden.",
    3,
    8,
    12,
    120,
    2.5,
  ],
  [
    "lat-pulldown",
    "Lat Pulldown",
    "Latzug",
    "A cable machine with an overhead bar pulled toward the upper chest.",
    "Kabelzug mit oberer Stange, die zur oberen Brust gezogen wird.",
    3,
    8,
    12,
    120,
    2.5,
  ],
  [
    "seated-row",
    "Seated Row",
    "Rudern",
    "A seated cable machine whose handles are pulled toward the torso.",
    "Sitzender Kabelzug, dessen Griffe zum Oberkörper gezogen werden.",
    3,
    8,
    12,
    120,
    2.5,
  ],
  [
    "leg-curl",
    "Seated Leg Curl",
    "Beinbeuger sitzend",
    "A machine where the knees bend against a padded lever.",
    "Maschine, bei der die Knie gegen eine gepolsterte Rolle gebeugt werden.",
    2,
    10,
    15,
    90,
    2.5,
  ],
  [
    "shoulder-press",
    "Shoulder Press",
    "Schulterpresse",
    "A seated machine with handles pressed upward from shoulder level.",
    "Sitzende Maschine, deren Griffe von Schulterhöhe nach oben gedrückt werden.",
    2,
    8,
    12,
    120,
    2.5,
  ],
  [
    "triceps-pushdown",
    "Triceps Press",
    "Trizepsdrücken",
    "A seated machine with handles pressed down to extend the elbows.",
    "Sitzende Maschine, deren Griffe zum Strecken der Ellbogen nach unten gedrückt werden.",
    2,
    10,
    15,
    90,
    2.5,
  ],
  [
    "biceps-curl",
    "Biceps Curl",
    "Bizeps Curl",
    "A machine used to curl the forearms toward the shoulders.",
    "Maschine, an der die Unterarme zu den Schultern gebeugt werden.",
    2,
    10,
    15,
    90,
    2.5,
  ],
].map((x: any) => ({
  id: x[0],
  nameEn: x[1],
  nameDe: x[2],
  nameRu: (
    {
      "leg-press": "Жим ногами сидя",
      "chest-press": "Жим от груди",
      "lat-pulldown": "Тяга верхнего блока",
      "seated-row": "Горизонтальная тяга",
      "leg-curl": "Сгибание ног сидя",
      "shoulder-press": "Жим на плечи",
      "triceps-pushdown": "Жим на трицепс",
      "biceps-curl": "Сгибание рук на бицепс",
    } as Record<string, string>
  )[x[0]],
  description: x[3],
  descriptionDe: x[4],
  descriptionRu: (
    {
      "leg-press":
        "Сидячий тренажёр с платформой, которую отталкивают обеими ногами.",
      "chest-press":
        "Сидячий тренажёр, в котором ручки на уровне груди выжимаются вперёд.",
      "lat-pulldown":
        "Блочный тренажёр с верхней перекладиной, которую тянут к груди.",
      "seated-row": "Сидячий тренажёр, ручки которого тянут к корпусу.",
      "leg-curl": "Тренажёр, где ноги сгибаются против мягкого валика.",
      "shoulder-press": "Сидячий тренажёр, в котором ручки выжимаются вверх.",
      "triceps-pushdown": "Сидячий тренажёр для жима рукоятей вниз.",
      "biceps-curl": "Тренажёр для сгибания рук к плечам.",
    } as Record<string, string>
  )[x[0]],
  instructions: "Use a controlled range of motion and keep stable posture.",
  instructionsDe:
    "Kontrollierten Bewegungsumfang verwenden und den Körper stabil halten.",
  instructionsRu:
    "Выполняйте движение подконтрольно и сохраняйте устойчивое положение тела.",
  targetMuscles: [] as string[],
  defaultSets: x[5],
  minReps: x[6],
  maxReps: x[7],
  defaultRestSeconds: x[8],
  defaultIncrement: x[9],
  images: [catalogImage(x[0], x[1])],
  machines: [],
}));
exercises.push(...catalog.optionalExercises.map((entry) => ({
  ...entry,
  images: hasCatalogImage(entry.id) ? [catalogImage(entry.id, entry.nameEn)] : [],
  machines: [],
})));

type GuestPlan = { archived?: boolean; id: string; name: string; exercises: any[]; orderChangedAt?: string };
type State = {
  templates: GuestPlan[];
  assignments: { weekday: number; templateId: string }[];
  sessions: any[];
  weights: any[];
  preferredWeekdays: number[];
  exerciseSettings: Record<
    string,
    {
      plannedSets: number;
      restSeconds?: number;
      increment?: number;
      measurementUnit: "kg" | "units";
      customName?: string | null;
      notes?: string | null;
      lastWeight?: number | null;
      lastReps?: number | null;
      lastRir?: number | null;
    }
  >;
};
const defaultPlan = (settings: State["exerciseSettings"] = {}): GuestPlan => ({
  id: "guest-full-body", name: "Default",
  exercises: exercises.filter((entry) => catalog.starterExerciseIds.includes(entry.id)).map((entry) => ({
    exerciseId: entry.id, customized: !!settings[entry.id], sets: settings[entry.id]?.plannedSets ?? entry.defaultSets,
    minReps: entry.minReps, maxReps: entry.maxReps,
    restSeconds: settings[entry.id]?.restSeconds ?? entry.defaultRestSeconds,
    increment: settings[entry.id]?.increment ?? entry.defaultIncrement,
    measurementUnit: settings[entry.id]?.measurementUnit || "kg",
    customName: settings[entry.id]?.customName || null, notes: settings[entry.id]?.notes || null,
  })),
});
const fresh = (): State => ({
  templates: [defaultPlan()],
  assignments: [0, 3, 5].map((weekday) => ({ weekday, templateId: "guest-full-body" })),
  sessions: [],
  weights: [],
  preferredWeekdays: [0, 3, 5],
  exerciseSettings: {},
});
const load = (): State => {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE) || "");
    if (!stored) return fresh();
    stored.weights = (stored.weights || []).filter(
      (x: any) => x.id !== "initial",
    );
    stored.preferredWeekdays ||= [0, 3, 5];
    stored.exerciseSettings ||= {};
    if (!stored.templates) {
      stored.templates = [defaultPlan(stored.exerciseSettings)];
      stored.assignments = stored.preferredWeekdays.map((weekday: number) => ({ weekday, templateId: "guest-full-body" }));
      // Persist the one-time migration without rewriting any sets or measurements.
      for (const active of stored.sessions || []) {
        active.templateId ||= "guest-full-body";
        active.template ||= { id: active.templateId, name: "Default" };
      }
      localStorage.setItem(STORAGE, JSON.stringify(stored));
    }
    stored.assignments ||= stored.preferredWeekdays.map((weekday: number) => ({ weekday, templateId: stored.templates[0].id }));
    return stored;
  } catch {
    return fresh();
  }
};
const save = (s: State) => localStorage.setItem(STORAGE, JSON.stringify(s));
const body = (init: RequestInit) =>
  init.body ? JSON.parse(String(init.body)) : {};
const summary = (s: any) => {
  const sets = s.exercises.flatMap((e: any) => e.sets);
  return {
    durationMinutes: s.finishedAt
      ? Math.max(
          1,
          Math.round(
            (+new Date(s.finishedAt) - +new Date(s.startedAt)) / 60000,
          ),
        )
      : null,
    exerciseCount: s.exercises.filter((e: any) => e.sets.length).length,
    setCount: sets.length,
    volume: sets.reduce((n: number, x: any) => n + x.weight * x.reps, 0),
  };
};
const serializeGuestSession = (s: any) => ({
  ...copy(s),
  summary: summary(s),
  exercises: s.exercises.map((e: any) => ({
    ...e,
    exercise: (() => {
      const current = exercises.find((entry) => entry.id === e.exercise.id);
      return current ? { ...e.exercise, nameEn: current.nameEn, nameDe: current.nameDe, nameRu: current.nameRu, images: current.images } : e.exercise;
    })(),
    increment: e.increment ?? e.exercise.defaultIncrement ?? 2.5,
    measurementUnit: e.measurementUnit || "kg",
    suggestIncrease:
      e.sets.length === e.plannedSets &&
      e.sets.every((x: any) => x.reps >= e.maxReps),
  })),
});
export async function guestApi(path: string, init: RequestInit = {}) {
  if (path.startsWith("/nutrition") || path === "/settings/nutrition") {
    const { guestNutritionApi } = await import("./nutritionGuest");
    return guestNutritionApi(path, init);
  }
  const state = load();
  const plans = () => state.templates.filter((plan) => !plan.archived);
  const session = (s: any) => {
    const result = serializeGuestSession(s);
    if (s.status === "active" && state.templates.some((plan) => plan.id === s.templateId && plan.archived))
      result.template = { ...result.template, archived: true };
    return result;
  };
  const method = init.method || "GET";
  if (path === "/exercises") return copy(exercises);
  if (path === "/exercises/history") {
    const recorded = new Set(state.sessions.filter((item) => item.status === "completed")
      .flatMap((item) => item.exercises.filter((entry: any) => entry.sets.length > 0).map((entry: any) => entry.exercise.id)));
    return copy(exercises.filter((entry) => recorded.has(entry.id)).sort((a,b) => a.nameEn.localeCompare(b.nameEn)));
  }
  if (path === "/dashboard") {
    const last = state.sessions.filter((s) => s.status === "completed").at(-1);
    const current = state.weights.at(-1)?.weight;
    const available = plans();
    return {
      nextWorkout: state.assignments.length ? nextDay(state.preferredWeekdays) : null,
      templates: available.map(({ id, name }) => ({ id, name })),
      template: (() => {
        const day = new Date(nextDay(state.preferredWeekdays)).getDay();
        const template = available.find((item) => item.id === state.assignments.find((entry) => entry.weekday === day)?.templateId) || available[0];
        if (!template) return null;
        return { id: template.id, name: template.name, exerciseCount: template.exercises.length };
      })(),
      last: last ? summary(last) : null,
      currentWeight: current,
      weightChange: null,
      achievements: [],
    };
  }
  if (path === "/workouts/active" && method === "GET") {
    const s = state.sessions.find((s) => s.status === "active");
    return s ? session(s) : null;
  }
  if (path === "/workouts/start") {
    const old = state.sessions.find((s) => s.status === "active");
    const { templateId, restartSessionId, introWeeks: intro } = body(init);
    const available = plans();
    const scheduledDay = new Date(nextDay(state.preferredWeekdays)).getDay();
    const scheduled = state.assignments.find((entry) => entry.weekday === scheduledDay);
    const id = templateId ?? scheduled?.templateId ?? available[0]?.id;
    const template = available.find((entry) => entry.id === id);
    if (!template) throw new Error("Workout not found");
    if (restartSessionId !== undefined) {
      if (!old || old.id !== restartSessionId || old.templateId !== template.id)
        throw new Error("Active workout not found");
      state.sessions = state.sessions.filter((item) => item !== old);
    } else if (old) return session(old);
    const eligible = new Set(template.exercises.map((entry) => entry.exerciseId));
    const previousWorkout = [...state.sessions].reverse()
      .filter((item) => item.status === "completed" && item.templateId === template.id &&
        (!template.orderChangedAt || item.startedAt >= template.orderChangedAt) &&
        item.exercises.some((entry: any) => eligible.has(entry.exercise.id) && entry.sets.length))
      .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt))[0];
    const firstSetTimes = new Map<string, number>();
    for (const entry of previousWorkout?.exercises ?? []) {
      if (!entry.sets.length) continue;
      firstSetTimes.set(entry.exercise.id, Math.min(...entry.sets.map((set: any) => Date.parse(set.completedAt))));
    }
    const firstSetTime = (id: string) => firstSetTimes.get(id) ?? Number.MAX_SAFE_INTEGER;
    const orderedExercises = [...template.exercises].sort((a, b) =>
      firstSetTime(a.exerciseId) - firstSetTime(b.exerciseId));
    const s = {
      templateId: template.id, template: { id: template.id, name: template.name },
      id: crypto.randomUUID(),
      startedAt: new Date().toISOString(),
      status: "active",
      exercises: orderedExercises.map((config: any, i: number) => {
        const e = exercises.find((entry) => entry.id === config.exerciseId)!;
        const settings = state.exerciseSettings[e.id];
        return {
          id: crypto.randomUUID(),
          exercise: copy(e),
          sortOrder: i + 1,
          plannedSets:
            config.customized ? config.sets : (intro &&
            [
              "leg-press",
              "chest-press",
              "lat-pulldown",
              "seated-row",
              "shoulder-press",
            ].includes(e.id)
              ? Math.min(2, config.sets)
              : config.sets),
          minReps: config.minReps,
          maxReps: config.maxReps,
          restSeconds: config.restSeconds,
          ...loadSettings(e.id, config.increment, config.measurementUnit),
          customName: config.customName || null,
          notes: config.notes || null,
          lastWeight: isXpress(e.id) && settings?.measurementUnit !== config.measurementUnit
            ? null : settings?.lastWeight ?? null,
          lastReps: settings?.lastReps ?? null,
          lastRir: settings?.lastRir ?? null,
          sets: [],
        };
      }),
    };
    state.sessions.push(s);
    save(state);
    return session(s);
  }
  const addMatch = path.match(/^\/workouts\/([^/]+)\/exercises$/);
  if (addMatch && method === "POST") {
    const active = state.sessions.find((item) => item.id === addMatch[1] && item.status === "active");
    if (!active) throw new Error("Active workout not found");
    const { exerciseId, replaceId } = body(init);
    const entry = exercises.find((item) => item.id === exerciseId);
    if (!entry) throw new Error("Exercise not found");
    const source = active.exercises.find((item: any) => item.id === replaceId);
    const included = active.exercises.some((item: any) => item.exercise.id === entry.id);
    if (replaceId !== undefined && (!source || source.sets.length || included ||
        !analogueIds(source.exercise.id).includes(entry.id))) throw new Error("Cannot replace machine");
    if (!included) {
      const settings = state.exerciseSettings[entry.id];
      const added = {
        id: crypto.randomUUID(), exercise: copy(entry),
        sortOrder: source?.sortOrder ?? Math.max(0, ...active.exercises.map((item: any) => item.sortOrder || 0)) + 1,
        plannedSets: source?.plannedSets ?? settings?.plannedSets ?? entry.defaultSets,
        minReps: source?.minReps ?? entry.minReps, maxReps: source?.maxReps ?? entry.maxReps,
        restSeconds: source?.restSeconds ?? settings?.restSeconds ?? entry.defaultRestSeconds,
        ...loadSettings(entry.id, settings?.increment ?? entry.defaultIncrement, settings?.measurementUnit),
        customName: settings?.customName || null, notes: settings?.notes || null,
        lastWeight: settings?.lastWeight ?? null, lastReps: settings?.lastReps ?? null,
        lastRir: settings?.lastRir ?? null, sets: [],
      };
      if (source) active.exercises[active.exercises.indexOf(source)] = added;
      else active.exercises.push(added);
      save(state);
    }
    return session(active);
  }
  const removeMatch = path.match(/^\/workouts\/([^/]+)\/exercises\/([^/?]+)(\?onlyIfEmpty=true)?$/);
  if (removeMatch && method === "DELETE") {
    const active = state.sessions.find((item) => item.id === removeMatch[1] && item.status === "active");
    if (!active) throw new Error("Active workout not found");
    const target = active.exercises.find((item: any) => item.id === removeMatch[2]);
    if (!target) throw new Error("Workout exercise not found");
    if (removeMatch[3] && target.sets.length) return session(active);
    active.exercises = active.exercises.filter((item: any) => item.id !== removeMatch[2]);
    save(state);
    return session(active);
  }
  let m = path.match(/^\/workouts\/([^/]+)\/sets$/);
  if (m && method === "POST") {
    const sessionId = m[1];
    const s = state.sessions.find((x) => x.id === sessionId);
    const b = body(init),
      e = s.exercises.find((x: any) => x.id === b.workoutExerciseId);
    if (usesXpressLevels(e.exercise.id, e.measurementUnit) && !validXpressLevel(b.weight))
      throw new Error("Invalid BodyCraft level");
    const row = {
      id: crypto.randomUUID(),
      setNumber: b.setNumber,
      weight: b.weight,
      reps: b.reps,
      rir: b.rir ?? null,
      completedAt: new Date().toISOString(),
    };
    e.sets.push(row);
    e.lastWeight = b.weight;
    e.lastReps = b.reps;
    e.lastRir = b.rir ?? null;
    state.exerciseSettings[e.exercise.id] = {
      ...(state.exerciseSettings[e.exercise.id] || {
        plannedSets: e.plannedSets,
        measurementUnit: e.measurementUnit,
      }),
      ...(isXpress(e.exercise.id) && { measurementUnit: e.measurementUnit, increment: e.increment }),
      lastWeight: b.weight,
      lastReps: b.reps,
      lastRir: b.rir ?? null,
    };
    save(state);
    return row;
  }
  m = path.match(/^\/workouts\/([^/]+)\/exercises\/([^/]+)\/settings$/);
  if (m && method === "PATCH") {
    const s = state.sessions.find((x) => x.id === m![1]);
    const e = s.exercises.find((x: any) => x.id === m![2]);
    const settings = body(init);
    if (isXpress(e.exercise.id) && e.measurementUnit !== settings.measurementUnit) {
      if (e.sets.length) throw new Error("Cannot change the load unit of logged sets");
      e.lastWeight = null;
    }
    if (usesXpressLevels(e.exercise.id, settings.measurementUnit)) settings.increment = 1;
    e.plannedSets = settings.plannedSets;
    e.restSeconds = settings.restSeconds;
    e.increment = settings.increment;
    e.measurementUnit = settings.measurementUnit;
    e.customName = settings.customName || null;
    e.notes = settings.notes || null;
    const config = plans().find((template) => template.id === s.templateId)?.exercises.find((entry) => entry.exerciseId === e.exercise.id);
    if (config) Object.assign(config, {
      customized: true, sets: settings.plannedSets, restSeconds: settings.restSeconds,
      increment: settings.increment, measurementUnit: settings.measurementUnit,
      customName: settings.customName || null, notes: settings.notes || null,
    });
    state.exerciseSettings[e.exercise.id] = {
      ...state.exerciseSettings[e.exercise.id],
      ...(isXpress(e.exercise.id) && state.exerciseSettings[e.exercise.id]?.measurementUnit !== settings.measurementUnit
        ? { lastWeight: null } : {}),
      plannedSets: settings.plannedSets,
      restSeconds: settings.restSeconds,
      increment: settings.increment,
      measurementUnit: settings.measurementUnit,
      customName: settings.customName || null,
      notes: settings.notes || null,
    };
    save(state);
    return session(s);
  }
  m = path.match(/^\/workouts\/([^/]+)\/sets\/([^/]+)$/);
  if (m && method === "DELETE") {
    const sessionId = m[1],
      setId = m[2];
    const s = state.sessions.find((x) => x.id === sessionId);
    for (const e of s.exercises)
      e.sets = e.sets.filter((x: any) => x.id !== setId);
    save(state);
    return null;
  }
  m = path.match(/^\/workouts\/([^/]+)\/finish$/);
  if (m) {
    const sessionId = m[1];
    const s = state.sessions.find((x) => x.id === sessionId);
    s.status = "completed";
    s.finishedAt = new Date().toISOString();
    save(state);
    return session(s);
  }
  m = path.match(/^\/workouts\/([^/]+)\/resume$/);
  if (m && method === "POST") {
    const s = state.sessions.find((x) => x.id === m![1]);
    const requestedDate = body(init).localDate;
    const finished = new Date(s.finishedAt);
    const finishedDate = `${finished.getFullYear()}-${String(
      finished.getMonth() + 1,
    ).padStart(2, "0")}-${String(finished.getDate()).padStart(2, "0")}`;
    if (s.status !== "completed" || finishedDate !== requestedDate)
      throw new Error("Only today's workout can be resumed");
    if (state.sessions.some((item) => item.status === "active"))
      throw new Error("An active workout already exists");
    s.status = "active";
    delete s.finishedAt;
    save(state);
    return session(s);
  }
  m = path.match(/^\/workouts\/([^/]+)\/active$/);
  if (m && method === "DELETE") {
    const index = state.sessions.findIndex(
      (session) => session.id === m![1] && session.status === "active",
    );
    if (index < 0) throw new Error("Active workout not found");
    state.sessions.splice(index, 1);
    save(state);
    return null;
  }
  m = path.match(/^\/workouts\/([^/]+)$/);
  if (m && method === "DELETE") {
    const index = state.sessions.findIndex(
      (session) => session.id === m![1] && session.status === "completed",
    );
    if (index < 0) throw new Error("Completed workout not found");
    state.sessions.splice(index, 1);
    save(state);
    return null;
  }
  if (path === "/history" || path === "/history/export")
    return state.sessions
      .filter((s) => s.status === "completed")
      .reverse()
      .map((item) => {
        const row = session(item);
        return path === "/history/export"
          ? { ...exportWorkout(row), summary: row.summary }
          : row;
      });
  m = path.match(/^\/exercises\/([^/]+)\/progress$/);
  if (m) {
    const exerciseId = m[1];
    const e = exercises.find((x: any) => x.id === exerciseId);
    return {
      exercise: e,
      history: state.sessions
        .filter((s) => s.status === "completed")
        .flatMap((s) => {
          const we = s.exercises.find((x: any) => x.exercise.id === exerciseId);
          return we?.sets.length
            ? [
                {
                  date: s.finishedAt,
                  measurementUnit: we.measurementUnit || "kg",
                  weight: Math.max(...we.sets.map((x: any) => x.weight)),
                  volume: we.sets.reduce(
                    (n: number, x: any) => n + x.weight * x.reps,
                    0,
                  ),
                  sets: we.sets,
                },
              ]
            : [];
        }),
    };
  }
  if (path === "/body-weight" && method === "GET") return copy(state.weights);
  if (path === "/body-weight" && method === "POST") {
    const b = body(init),
      row = {
        id: crypto.randomUUID(),
        date: b.date,
        weight: b.weight,
        notes: b.notes,
      };
    state.weights = state.weights.filter(
      (x) => String(x.date).slice(0, 10) !== b.date,
    );
    state.weights.push(row);
    state.weights.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    save(state);
    return row;
  }
  const program = () => ({
    preferredWeekdays: [...state.preferredWeekdays], assignments: copy(state.assignments),
    templates: plans().map((template) => ({ ...copy(template), exercises: template.exercises.map((entry) => ({ ...entry, exercise: copy(exercises.find((item) => item.id === entry.exerciseId)) })) })),
  });
  if (path === "/settings/program" && method === "GET") return program();
  if (path === "/settings/program" && method === "PATCH") {
    const payload = body(init);
    const assignments = payload.assignments || payload.preferredWeekdays?.map((weekday: number) => ({ weekday, templateId: state.assignments.find((day) => day.weekday === weekday)?.templateId || plans()[0]?.id }));
    if (!Array.isArray(assignments) || !assignments.length || assignments.length > 7 || new Set(assignments.map((a: any) => a.weekday)).size !== assignments.length || assignments.some((day: any) => !Number.isInteger(day.weekday) || day.weekday < 0 || day.weekday > 6 || !plans().some((template) => template.id === day.templateId)))
      throw new Error("Select valid training days and workouts");
    state.assignments = assignments;
    state.preferredWeekdays = assignments.map((day: any) => day.weekday).sort((a: number, b: number) => a - b);
    save(state); return program();
  }
  const planMatch = path.match(/^\/settings\/workouts(?:\/([^/]+))?$/);
  if (planMatch?.[1] && method === "DELETE") {
    const plan = plans().find((item) => item.id === planMatch[1]);
    if (!plan) throw new Error("Workout not found");
    plan.archived = true;
    state.assignments = state.assignments.filter((day) => day.templateId !== plan.id);
    state.preferredWeekdays = state.assignments.map((day) => day.weekday).sort((a, b) => a - b);
    save(state);
    return program();
  }
  if (planMatch && (method === "POST" || method === "PATCH")) {
    const payload = body(init); const name = String(payload.name || "").trim();
    const entries = payload.exercises;
    if (!name || name.length > 80 || !Array.isArray(entries) || !entries.length || entries.length > 50 ||
      new Set(entries.map((e: any) => e.exerciseId)).size !== entries.length || entries.some((e: any) => !exercises.some((item) => item.id === e.exerciseId) || !Number.isInteger(e.sets) || e.sets < 1 || e.sets > 20 || !Number.isInteger(e.minReps) || !Number.isInteger(e.maxReps) || e.minReps < 1 || e.maxReps > 100 || e.minReps > e.maxReps || !Number.isInteger(e.restSeconds) || e.restSeconds < 30 || e.restSeconds > 600 || !(e.increment > 0 && e.increment <= 100) || !["kg", "units"].includes(e.measurementUnit)))
      throw new Error("Invalid workout settings");
    const existing = method === "PATCH" ? plans().find((template) => template.id === planMatch[1]) : undefined;
    if (method === "PATCH" && !existing) throw new Error("Workout not found");
    if (plans().some((template) => template.id !== existing?.id && template.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new Error("A workout with this name already exists");
    const template: GuestPlan = existing || { id: crypto.randomUUID(), name, exercises: [] };
    if (existing && (existing.exercises.length !== entries.length ||
        existing.exercises.some((entry, index) => entry.exerciseId !== entries[index].exerciseId))) {
      template.orderChangedAt = new Date().toISOString();
    }
    template.name = name;
    template.exercises = entries.map((entry: any) => ({
      ...template.exercises.find((item) => item.exerciseId === entry.exerciseId), ...entry,
      ...loadSettings(entry.exerciseId, entry.increment, entry.measurementUnit), customized: true,
    }));
    if (!existing) state.templates.push(template);
    save(state); return program();
  }
  if (path.match(/^\/exercises\//) && method === "PATCH") return {};
  throw new Error(`Unsupported guest operation: ${method} ${path}`);
}
function nextDay(preferredWeekdays: number[]) {
  const d = new Date();
  for (let i = 0; i < 8; i++) {
    if (preferredWeekdays.includes(d.getDay())) return d.toISOString();
    d.setDate(d.getDate() + 1);
  }
  return d.toISOString();
}
