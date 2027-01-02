import { beforeEach, describe, expect, it, vi } from "vitest";
import { guestApi } from "./guest";
import { getLanguage, tr } from "./i18n";

const values = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
    removeItem: (k: string) => values.delete(k),
  },
});

describe("guest persistence", () => {
  beforeEach(() => values.clear());
  it("archives a plan, clears only its days and preserves history and the current workout", async () => {
    const post = (path: string, data: object = {}) =>
      guestApi(path, { method: "POST", body: JSON.stringify(data) });
    const original = (await guestApi("/settings/program")).templates[0];
    const draft = { name: "Home", exercises: [original.exercises[0]] };
    const { templates } = await post("/settings/workouts", draft);
    const templateId = templates[1].id;
    await guestApi("/settings/program", { method: "PATCH", body: JSON.stringify({ assignments: [
      { weekday: 0, templateId }, { weekday: 1, templateId: original.id }, { weekday: 3, templateId },
    ] }) });
    const start = (restartSessionId?: string) => post("/workouts/start", { templateId, restartSessionId });
    const record = (workout: any) => post(`/workouts/${workout.id}/sets`, {
      workoutExerciseId: workout.exercises[0].id, setNumber: 1, weight: 40, reps: 12,
    });
    const previous = await start();
    await record(previous);
    await post(`/workouts/${previous.id}/finish`);
    const history = await guestApi("/history");
    const current = await start((await start()).id);
    await record(current);
    const path = `/settings/workouts/${templateId}`;
    const after = await guestApi(path, { method: "DELETE" });
    expect(after.templates.map((plan: any) => plan.id)).toEqual([original.id]);
    expect(after.assignments).toEqual([{ weekday: 1, templateId: original.id }]);
    expect(after.preferredWeekdays).toEqual([1]);
    expect((await guestApi("/dashboard")).template.id).toBe(original.id);
    await expect(start(current.id)).rejects.toThrow();
    await expect(guestApi(path, { method: "PATCH", body: JSON.stringify(draft) })).rejects.toThrow();
    await expect(guestApi("/settings/program", { method: "PATCH",
      body: JSON.stringify({ assignments: [{ weekday: 2, templateId }] }) })).rejects.toThrow();
    const active = await guestApi("/workouts/active");
    expect(active).toMatchObject({ id: current.id, template: { archived: true } });
    expect(active.exercises[0].sets[0].weight).toBe(40);
    expect(await guestApi("/history")).toEqual(history);
    await post(`/workouts/${current.id}/finish`);
    await expect(start()).rejects.toThrow();
    const replacement = await post("/settings/workouts", { ...draft, name: "HOME" });
    expect(replacement.templates[1].id).not.toBe(templateId);
    expect((await guestApi("/history"))[0].template.name).toBe("Home");
  });

  it("keeps an empty programme after deleting the last plan until a new one is created", async () => {
    const original = (await guestApi("/settings/program")).templates[0];
    await guestApi(`/settings/workouts/${original.id}`, { method: "DELETE" });
    expect(await guestApi("/settings/program")).toEqual({ templates: [], assignments: [], preferredWeekdays: [] });
    expect(await guestApi("/dashboard")).toMatchObject({ template: null, nextWorkout: null });
    await expect(guestApi("/workouts/start", { method: "POST" })).rejects.toThrow();
    const created = await guestApi("/settings/workouts", {
      method: "POST", body: JSON.stringify({ name: original.name, exercises: [original.exercises[0]] }),
    });
    const next = await guestApi("/workouts/start", { method: "POST" });
    expect(next.templateId).toBe(created.templates[0].id);
    expect(next.templateId).not.toBe(original.id);
  });

  it("keeps XPress levels across workouts and respects a switch to kilograms", async () => {
    const catalogue = await guestApi("/exercises");
    const xpress = catalogue.filter((entry: { id: string }) => entry.id.startsWith("xpress-"));
    expect(xpress).toHaveLength(48);
    expect(xpress.every((entry: { defaultIncrement: number }) => entry.defaultIncrement === 1)).toBe(true);
    const post = (path: string, payload: object) =>
      guestApi(path, { method: "POST", body: JSON.stringify(payload) });
    const entry = {
      exerciseId: "xpress-leg-press", sets: 2, minReps: 8, maxReps: 12, restSeconds: 90,
      increment: 1, measurementUnit: "units",
    };
    const program = await post("/settings/workouts", { name: "Home", exercises: [entry] });
    const templateId = program.templates.at(-1).id;
    const first = await post("/workouts/start", { templateId });
    expect(first.exercises[0]).toMatchObject({ measurementUnit: "units", increment: 1 });
    const save = (weight: number) => post(`/workouts/${first.id}/sets`, {
      workoutExerciseId: first.exercises[0].id, setNumber: 1, weight, reps: 10,
    });
    for (const weight of [0, 1.5, 21]) await expect(save(weight)).rejects.toThrow("Invalid BodyCraft level");
    await save(12);
    await post(`/workouts/${first.id}/finish`, {});
    const second = await post("/workouts/start", { templateId });
    expect(second.exercises[0].lastWeight).toBe(12);
    const switchUnit = (measurementUnit: string) => guestApi(`/workouts/${second.id}/exercises/${second.exercises[0].id}/settings`, {
      method: "PATCH", body: JSON.stringify({ measurementUnit, increment: 2.5, plannedSets: 2, restSeconds: 90 }),
    });
    expect((await switchUnit("kg")).exercises[0].lastWeight).toBeNull();
    expect((await switchUnit("units")).exercises[0]).toMatchObject({ increment: 1, lastWeight: null });
    await post(`/workouts/${second.id}/sets`, { workoutExerciseId: second.exercises[0].id, setNumber: 1, weight: 10, reps: 8 });
    await expect(switchUnit("kg")).rejects.toThrow("Cannot change the load unit");
    await post(`/workouts/${second.id}/finish`, {});
    await guestApi(`/settings/workouts/${templateId}`, {
      method: "PATCH",
      body: JSON.stringify({ name: "Home", exercises: [{ ...entry, measurementUnit: "kg", increment: 2.5 }] }),
    });
    const third = await post("/workouts/start", { templateId });
    expect(third.exercises[0]).toMatchObject({ measurementUnit: "kg", increment: 2.5, lastWeight: null });
  });

  it("keeps an active workout and completed set in local storage", async () => {
    const started: any = await guestApi("/workouts/start", {
      method: "POST",
      body: JSON.stringify({ introWeeks: true }),
    });
    const exercise = started.exercises[0];
    expect(exercise.increment).toBe(2.5);
    await guestApi(`/workouts/${started.id}/sets`, {
      method: "POST",
      body: JSON.stringify({
        workoutExerciseId: exercise.id,
        setNumber: 1,
        weight: 40,
        reps: 12,
      }),
    });
    const restored: any = await guestApi("/workouts/active");
    expect(restored.id).toBe(started.id);
    expect(restored.exercises[0].sets[0]).toMatchObject({
      weight: 40,
      reps: 12,
    });
    expect(values.get("kirfit_guest_data_v1")).toContain('"weight":40');
  });
  it("restores guest order by first logged set until the plan is explicitly reordered", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const post = (path: string, payload: object = {}) => guestApi(path, { method: "POST", body: JSON.stringify(payload) });
      const initial = await post("/workouts/start");
      const [first, second, third, ...remaining] = initial.exercises;
      const ids = (workout: any) => workout.exercises.map((e: any) => e.exercise.id);
      for (const [exercise, setNumber] of [[third, 1], [second, 1], [third, 2]]) {
        vi.setSystemTime(Date.now() + 1000);
        await post(`/workouts/${initial.id}/sets`, { workoutExerciseId: exercise.id, setNumber, weight: 20, reps: 10 });
      }
      await post(`/workouts/${initial.id}/finish`);
      const next = await post("/workouts/start");
      expect(ids(next)).toEqual([third, second, first, ...remaining].map((e) => e.exercise.id));
      expect(ids(await guestApi("/workouts/active"))).toEqual(ids(next));
      await post(`/workouts/${next.id}/finish`);

      const program = await guestApi("/settings/program");
      const template = program.templates[0];
      expect(template.exercises.map((e: any) => e.exerciseId)).toEqual(ids(initial));
      const reordered = [...template.exercises.slice(1), template.exercises[0]];
      vi.setSystemTime(Date.now() + 1000);
      await guestApi(`/settings/workouts/${template.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: template.name, exercises: reordered }),
      });
      expect(ids(await post("/workouts/start"))).toEqual(reordered.map((e) => e.exerciseId));
    } finally {
      vi.useRealTimers();
    }
  });
  it("starts without invented body weight and persists chosen training days", async () => {
    expect(await guestApi("/body-weight")).toEqual([]);
    await guestApi("/settings/program", {
      method: "PATCH",
      body: JSON.stringify({ preferredWeekdays: [2, 4] }),
    });
    expect(await guestApi("/settings/program")).toMatchObject({
      preferredWeekdays: [2, 4],
    });
  });
  it("persists set count, rest time and unit settings for the next workout", async () => {
    const started: any = await guestApi("/workouts/start", {
      method: "POST",
      body: JSON.stringify({ introWeeks: true }),
    });
    const exercise = started.exercises[0];
    const updated: any = await guestApi(
      `/workouts/${started.id}/exercises/${exercise.id}/settings`,
      {
        method: "PATCH",
        body: JSON.stringify({
          plannedSets: 4,
          restSeconds: 75,
          increment: 1.25,
          measurementUnit: "units",
          customName: "Тренажёр у окна",
        }),
      },
    );
    expect(updated.exercises[0]).toMatchObject({
      plannedSets: 4,
      restSeconds: 75,
      increment: 1.25,
      measurementUnit: "units",
      customName: "Тренажёр у окна",
    });
    await guestApi(`/workouts/${started.id}/sets`, {
      method: "POST",
      body: JSON.stringify({
        workoutExerciseId: exercise.id,
        setNumber: 1,
        weight: 17,
        reps: 11,
        rir: 2,
      }),
    });
    await guestApi(`/workouts/${started.id}/finish`, { method: "POST" });
    const next: any = await guestApi("/workouts/start", {
      method: "POST",
      body: JSON.stringify({ introWeeks: true }),
    });
    expect(next.exercises[0]).toMatchObject({
      plannedSets: 4,
      restSeconds: 75,
      increment: 1.25,
      measurementUnit: "units",
      customName: "Тренажёр у окна",
      lastWeight: 17,
      lastReps: 11,
      lastRir: 2,
    });
  });
  it("resumes a workout completed today", async () => {
    const started: any = await guestApi("/workouts/start", { method: "POST" });
    await guestApi(`/workouts/${started.id}/finish`, { method: "POST" });
    const today = new Date();
    const localDate = `${today.getFullYear()}-${String(
      today.getMonth() + 1,
    ).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const resumed: any = await guestApi(`/workouts/${started.id}/resume`, {
      method: "POST",
      body: JSON.stringify({
        localDate,
        timezoneOffsetMinutes: today.getTimezoneOffset(),
      }),
    });
    expect(resumed).toMatchObject({ id: started.id, status: "active" });
    expect(resumed.finishedAt).toBeUndefined();
  });
  it("deletes a completed workout from history", async () => {
    const started: any = await guestApi("/workouts/start", { method: "POST" });
    await guestApi(`/workouts/${started.id}/finish`, { method: "POST" });
    expect(await guestApi("/history")).toHaveLength(1);
    await guestApi(`/workouts/${started.id}`, { method: "DELETE" });
    expect(await guestApi("/history")).toEqual([]);
  });
  it("cancels an active workout so a fresh one can start", async () => {
    const started: any = await guestApi("/workouts/start", { method: "POST" });
    await guestApi(`/workouts/${started.id}/active`, { method: "DELETE" });
    expect(await guestApi("/workouts/active")).toBeNull();
    const restarted: any = await guestApi("/workouts/start", {
      method: "POST",
    });
    expect(restarted.id).not.toBe(started.id);
  });

  it("provides Russian interface messages", () => {
    localStorage.setItem("kirfit_language", "ru");
    expect(tr("startWorkout")).toBe("Начать тренировку");
    expect(tr("continueWorkout")).toBe("Продолжить тренировку");
    expect(tr("unfinishedWorkout")).toBe("Не закончена");
    expect(tr("guestWarning")).toContain("данные");
  });
  it("detects a supported browser language and falls back to English", () => {
    localStorage.removeItem("kirfit_language");
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { languages: ["de-DE"] },
    });
    expect(getLanguage()).toBe("de");
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { languages: ["fr-FR"] },
    });
    expect(getLanguage()).toBe("en");
  });
});


describe("optional catalogue machines", () => {
  it("keeps each brand's load profile and completed sets when swapping an unstarted machine", async () => {
    values.clear();
    const post = (path: string, data = {}) => guestApi(path, { method: "POST", body: JSON.stringify(data) });
    const first = await post("/workouts/start");
    const path = `/workouts/${first.id}`;
    const life = first.exercises[0];
    const target = "tg900-leg-press";
    const mixed = await post(`${path}/exercises`, { exerciseId: target });
    const techno = mixed.exercises.at(-1);
    expect(techno.exercise.id).toBe(target);
    await expect(post(`${path}/exercises`, { exerciseId: target, replaceId: life.id })).rejects.toThrow();
    await guestApi(`${path}/exercises/${techno.id}/settings`, {
      method: "PATCH", body: JSON.stringify({
        plannedSets: 5, restSeconds: 180, measurementUnit: "units", increment: 1, customName: "Stack", notes: "Pin 3",
      }),
    });
    await post(`${path}/sets`, { workoutExerciseId: life.id, setNumber: 1, weight: 80, reps: 12, rir: 2 });
    await post(`${path}/sets`, { workoutExerciseId: techno.id, setNumber: 1, weight: 9, reps: 7, rir: 1 });
    await post(`${path}/finish`);
    const history = await guestApi("/history");
    const plans = await guestApi("/settings/program");
    const next = await post("/workouts/start");
    const source = next.exercises[0];
    expect(source).toMatchObject({ lastWeight: 80, measurementUnit: "kg", increment: 2.5 });
    const swap = (replaceId: string, exerciseId: string) =>
      post(`/workouts/${next.id}/exercises`, { replaceId, exerciseId });
    await expect(swap(source.id, "tg900-chest-press")).rejects.toThrow();
    const changed = await swap(source.id, target);
    const replacement = changed.exercises[0];
    expect(replacement.id).not.toBe(source.id);
    expect(replacement).toMatchObject({
      exercise: { id: target }, plannedSets: 3, minReps: 10, maxReps: 12, restSeconds: 120, sortOrder: 1,
      lastWeight: 9, lastReps: 7, lastRir: 1, measurementUnit: "units", increment: 1,
      customName: "Stack", notes: "Pin 3", sets: [],
    });
    expect(changed.exercises.slice(1)).toEqual(next.exercises.slice(1));
    expect((await guestApi("/exercises/leg-press/progress")).history).toMatchObject([{ weight: 80, measurementUnit: "kg" }]);
    expect((await guestApi(`/exercises/${target}/progress`)).history).toMatchObject([{ weight: 9, measurementUnit: "units" }]);
    const back = (await swap(replacement.id, "leg-press")).exercises[0];
    expect(back).toMatchObject({ lastWeight: 80, lastReps: 12, lastRir: 2, measurementUnit: "kg", increment: 2.5 });
    await post(`/workouts/${next.id}/sets`, { workoutExerciseId: back.id, setNumber: 1, weight: 85, reps: 10 });
    const started = await guestApi("/workouts/active");
    await expect(swap(back.id, target)).rejects.toThrow();
    expect(await guestApi("/workouts/active")).toEqual(started);
    expect(await guestApi("/history")).toEqual(history);
    expect(await guestApi("/settings/program")).toEqual(plans);
  });

  it("lists all 99 catalogue entries but keeps each fresh workout at the original eight", async () => {
    values.clear();
    const catalogue: any[] = await guestApi("/exercises");
    expect(catalogue).toHaveLength(99);
    const active: any = await guestApi("/workouts/start", { method: "POST" });
    expect(active.exercises).toHaveLength(8);
    const extra = catalogue.find((entry) => entry.id === "pectoral-fly-rear-deltoid");
    const path = `/workouts/${active.id}/exercises`;
    for (let i = 0; i < 2; i++) {
      const updated: any = await guestApi(path, { method: "POST", body: JSON.stringify({ exerciseId: extra.id }) });
      expect(updated.exercises).toHaveLength(9);
    }
    await guestApi(`/workouts/${active.id}/finish`, { method: "POST" });
    await expect(guestApi(path, { method: "POST", body: JSON.stringify({ exerciseId: extra.id }) })).rejects.toThrow();
    const next: any = await guestApi("/workouts/start", { method: "POST" });
    expect(next.exercises).toHaveLength(8);
  });
});


describe("named guest workouts", () => {
  beforeEach(() => values.clear());
  it("migrates legacy preferences and settings to Default without changing recorded sets", async () => {
    const active: any = await guestApi("/workouts/start", { method: "POST" });
    await guestApi(`/workouts/${active.id}/sets`, { method: "POST", body: JSON.stringify({ workoutExerciseId: active.exercises[0].id, setNumber: 1, weight: 35, reps: 11 }) });
    const legacy = JSON.parse(values.get("kirfit_guest_data_v1")!);
    delete legacy.templates; delete legacy.assignments;
    legacy.preferredWeekdays = [1, 4, 6];
    legacy.exerciseSettings["leg-press"] = { ...legacy.exerciseSettings["leg-press"], plannedSets: 5, restSeconds: 150, increment: 5, measurementUnit: "kg", customName: "Old machine", notes: "Seat 4" };
    const before = structuredClone(legacy.sessions[0].exercises);
    values.set("kirfit_guest_data_v1", JSON.stringify(legacy));
    const program: any = await guestApi("/settings/program");
    expect(program.templates[0]).toMatchObject({ id: "guest-full-body", name: "Default" });
    expect(program.templates[0].exercises[0]).toMatchObject({ sets: 5, restSeconds: 150, customName: "Old machine", notes: "Seat 4" });
    expect(program.assignments).toEqual([1,4,6].map((weekday) => ({ weekday, templateId: "guest-full-body" })));
    expect(JSON.parse(values.get("kirfit_guest_data_v1")!).sessions[0].exercises).toEqual(before);
  });
  it("assigns an independently configured plan to a day and preserves active session data during edits", async () => {
    const base: any = await guestApi("/settings/program");
    const config = (exerciseId: string, sets = 3) => ({ exerciseId, sets, minReps: 8, maxReps: 12, restSeconds: 90, increment: 2.5, measurementUnit: "kg" });
    const created: any = await guestApi("/settings/workouts", { method: "POST", body: JSON.stringify({ name: "Upper", exercises: [config("pectoral-fly-rear-deltoid",4), config("seated-row",2)] }) });
    const plan = created.templates.find((entry: any) => entry.name === "Upper");
    const today = new Date().getDay();
    await guestApi("/settings/program", { method: "PATCH", body: JSON.stringify({ assignments: [{ weekday: today, templateId: plan.id }] }) });
    expect((await guestApi("/dashboard")).template.name).toBe("Upper");
    const active: any = await guestApi("/workouts/start", { method: "POST", body: JSON.stringify({ templateId: plan.id }) });
    expect(active.exercises.map((entry: any) => entry.plannedSets)).toEqual([4,2]);
    const before = structuredClone(active);
    await guestApi(`/settings/workouts/${plan.id}`, { method: "PATCH", body: JSON.stringify({ name: "Upper revised", exercises: [config("seated-row",5)] }) });
    expect(await guestApi("/workouts/active")).toEqual(before);
    await guestApi(`/workouts/${active.id}/finish`, { method: "POST" });
    const next: any = await guestApi("/workouts/start", { method: "POST", body: JSON.stringify({ templateId: plan.id }) });
    expect(next.exercises.map((entry: any) => entry.exercise.id)).toEqual(["seated-row"]);
    expect(next.exercises[0].plannedSets).toBe(5);
    const restored: any = await guestApi("/settings/program");
    expect(restored.templates.find((t: any) => t.id === base.templates[0].id).exercises).toHaveLength(8);
    await expect(guestApi("/settings/program", { method: "PATCH", body: JSON.stringify({ assignments: [{ weekday: today, templateId: "missing" }] }) })).rejects.toThrow();
  });
});


describe("personal machine progress catalogue", () => {
  it("excludes unlogged machines and active-only sessions from history", async () => {
    values.clear();
    expect(await guestApi("/exercises/history")).toEqual([]);
    const active: any = await guestApi("/workouts/start", { method: "POST" });
    await guestApi(`/workouts/${active.id}/sets`, { method: "POST", body: JSON.stringify({ workoutExerciseId: active.exercises[0].id, setNumber: 1, weight: 30, reps: 10 }) });
    expect(await guestApi("/exercises/history")).toEqual([]);
    await guestApi(`/workouts/${active.id}/finish`, { method: "POST" });
    const recorded: any[] = await guestApi("/exercises/history");
    expect(recorded.map((entry) => entry.id)).toEqual(["leg-press"]);
    await guestApi(`/workouts/${active.id}`, { method: "DELETE" });
    expect(await guestApi("/exercises/history")).toEqual([]);
  });
});
