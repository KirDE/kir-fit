import { BigNumber } from "@prisma/orm-postgres/runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import jwt from "jsonwebtoken";
import request from "supertest";
import { createStarterTemplateIfMissing } from "./queries.js";

describe.skipIf(!process.env.DATABASE_URL)("named workout plans and schedule", () => {
  const prefix = `plans-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const secret = "named-plan-test-secret-at-least-32-characters";
  let api: typeof import("./server.js");
  let uid: string, otherUid: string, token: string, defaultId: string, foreignId: string, planId: string, sessionId: string;
  const machineIds = [`${prefix}-a`, `${prefix}-b`];
  const entry = (exerciseId: string, sets = 3) => ({ exerciseId, sets, minReps: 8, maxReps: 12, restSeconds: 90, increment: 2.5, measurementUnit: "kg" });
  const post = (url: string) => request(api.app).post(url).set("Authorization", `Bearer ${token}`);
  const patch = (url: string) => request(api.app).patch(url).set("Authorization", `Bearer ${token}`);
  const get = (url: string) => request(api.app).get(url).set("Authorization", `Bearer ${token}`);
  beforeAll(async () => {
    process.env.NODE_ENV = "test"; process.env.JWT_SECRET = secret; process.env.UPLOAD_DIR = `/tmp/${prefix}`; process.env.OPENAI_API_KEY = "";
    api = await import("./server.js");
    for (const id of machineIds) await api.db.orm.public.Exercise.create({id,
nameEn: id,
nameDe: id,
description: "Test",
instructions: "Controlled motion",
targetMuscles: [],
equipmentType: "machine",
exerciseType: "isolation",
defaultSets: 3,
minReps: 8,
maxReps: 12,
defaultRestSeconds: 90,
defaultIncrement: new BigNumber(2.5)});
    for (const other of [false, true]) {
      const user = await api.db.orm.public.User.create({username: `${prefix}-${other}`,
displayName: "Plan Test"});
      const program = await api.db.orm.public.WorkoutProgram.create({userId: user.id,
name: prefix,
active: true,
preferredWeekdays: [1, 4]});
      const template = await api.db.orm.public.WorkoutTemplate.create({programId: program.id,
name: "Default",
exercises: q=>q.create({...entry(machineIds[0]), increment:new BigNumber(2.5),
sortOrder: 1})});
      await api.db.orm.public.WorkoutDayAssignment.createAll([1,4].map((weekday) => ({ programId: program.id, weekday, templateId: template.id })));
      if (other) { otherUid = user.id; foreignId = template.id; }
      else { uid = user.id; defaultId = template.id; token = jwt.sign({ sub: uid }, secret); }
    }
  });
  afterAll(async () => {
    for (const userId of [uid, otherUid].filter(Boolean)) {
      await api.db.orm.public.WorkoutSession.where({userId}).deleteAndCount();
      await api.db.orm.public.WorkoutDayAssignment.where(r=>r.program.some({ userId })).deleteAndCount();
      await api.db.orm.public.WorkoutTemplateExercise.where(r=>r.template.some(t=>t.program.some({ userId }))).deleteAndCount();
      await api.db.orm.public.WorkoutTemplate.where(r=>r.program.some({ userId })).deleteAndCount();
      await api.db.orm.public.WorkoutProgram.where({userId}).deleteAndCount();
      await api.db.orm.public.User.where({id: userId}).deleteFirst();
    }
    await api.db.orm.public.Exercise.where(r=>r.id.in(machineIds)).deleteAndCount(); await api.db.close();
  });
  it("creates an owned named plan without changing Default or its selected days", async () => {
    const result = await post("/api/settings/workouts").send({ name: "Upper", exercises: [entry(machineIds[1], 4)] });
    expect(result.status).toBe(201); planId = result.body.templates.find((t: any) => t.name === "Upper").id;
    expect(result.body.templates.find((t: any) => t.id === defaultId).exercises).toHaveLength(1);
    expect(result.body.assignments.map((day: any) => day.templateId)).toEqual([defaultId, defaultId]);
    const dashboard = await get("/api/dashboard");
    expect(dashboard.body.templates).toHaveLength(2);
    expect(dashboard.body.templates).toEqual(expect.arrayContaining([
      { id: defaultId, name: "Default" },
      { id: planId, name: "Upper" },
    ]));
    expect((await post("/api/settings/workouts").send({ name: "upper", exercises: [entry(machineIds[1])] })).status).toBe(409);
    expect((await post("/api/settings/workouts").send({ name: "Empty", exercises: [] })).status).toBe(400);
  });
  it("rejects foreign plans and invalid assignments without mutating the schedule", async () => {
    expect((await patch(`/api/settings/workouts/${foreignId}`).send({ name: "Stolen", exercises: [entry(machineIds[0])] })).status).toBe(404);
    expect((await patch("/api/settings/program").send({ assignments: [{ weekday: 1, templateId: foreignId }] })).status).toBe(400);
    expect((await patch("/api/settings/program").send({ assignments: [{ weekday: 1, templateId: planId }, { weekday: 1, templateId: defaultId }] })).status).toBe(400);
    expect((await get("/api/settings/program")).body.assignments.map((day: any) => day.templateId)).toEqual([defaultId, defaultId]);
  });
  it("selects the assigned plan using the client's local calendar day", async () => {
    expect((await patch("/api/settings/program").send({ assignments: [{ weekday: 1, templateId: planId }, { weekday: 4, templateId: defaultId }] })).status).toBe(200);
    const monday = await get("/api/dashboard").set("X-Kirfit-Local-Date", "2026-11-02");
    expect(monday.body.template).toMatchObject({ id: planId, name: "Upper", exerciseCount: 1 });
    const thursday = await get("/api/dashboard").set("X-Kirfit-Local-Date", "2026-11-05");
    expect(thursday.body.template.id).toBe(defaultId);
    const started = await post("/api/workouts/start").send({ templateId: planId, clientMutationId: crypto.randomUUID() });
    expect(started.status).toBe(201); sessionId = started.body.id;
    expect(started.body.exercises.map((e: any) => e.exercise.id)).toEqual([machineIds[1]]);
    expect(started.body.exercises[0].plannedSets).toBe(4);
    const logged = await post(`/api/workouts/${sessionId}/sets`).send({ workoutExerciseId: started.body.exercises[0].id, setNumber: 1, weight: 25, reps: 10, clientMutationId: crypto.randomUUID() });
    expect(logged.status).toBe(201);
  });
  it("edits ordered exercises for future sessions without altering an active workout or its sets", async () => {
    const before = await api.db.orm.public.WorkoutSession.where({id: sessionId}).include("exercises",q=>q.include("sets")).firstOrThrow();
    const edit = await patch(`/api/settings/workouts/${planId}`).send({ name: "Upper revised", exercises: [entry(machineIds[0], 2), entry(machineIds[1], 5)] });
    expect(edit.status).toBe(200);
    const after = await api.db.orm.public.WorkoutSession.where({id: sessionId}).include("exercises",q=>q.include("sets")).firstOrThrow();
    expect(after).toEqual(before);
    expect((await post(`/api/workouts/${sessionId}/finish`).send({})).status).toBe(200);
    const next = await post("/api/workouts/start").send({ templateId: planId, clientMutationId: crypto.randomUUID() });
    expect(next.body.exercises.map((e: any) => e.exercise.id)).toEqual(machineIds);
    expect(next.body.exercises.map((e: any) => e.plannedSets)).toEqual([2,5]);
  });
  it("uses the first logged set from the latest completed workout of the same plan", async () => {
    const start = (templateId: string) => post("/api/workouts/start").send({ templateId, clientMutationId: crypto.randomUUID() });
    const createPlan = async (name: string) => {
      const result = await post("/api/settings/workouts").send({ name, exercises: machineIds.map((id) => entry(id)) });
      expect(result.status).toBe(201);
      return result.body.templates.find((t: any) => t.name === name).id as string;
    };
    const repeatedPlan = await createPlan("Order test");
    const anotherPlan = await createPlan("Independent plan");
    const initial = await start(repeatedPlan);
    const ids = (result: request.Response) => result.body.exercises.map((e: any) => e.exercise.id);
    expect(initial.status).toBe(201);
    expect(ids(initial)).toEqual(machineIds);
    const [first, second] = initial.body.exercises;
    for (const [exerciseId, setNumber] of [[second.id, 1], [first.id, 1], [second.id, 2]]) {
      const saved = await post(`/api/workouts/${initial.body.id}/sets`).send({
        workoutExerciseId: exerciseId, setNumber, weight: 20, reps: 10, clientMutationId: crypto.randomUUID(),
      });
      expect(saved.status).toBe(201);
    }
    const finish = async (id: string) => expect((await post(`/api/workouts/${id}/finish`).send({})).status).toBe(200);
    await finish(initial.body.id);
    const independent = await start(anotherPlan);
    expect(ids(independent)).toEqual(machineIds);
    await finish(independent.body.id);
    const next = await start(repeatedPlan);
    expect(ids(next)).toEqual([...machineIds].reverse());
    await finish(next.body.id); // An empty completion doesn't erase the remembered order.
    expect(ids(await start(repeatedPlan))).toEqual([...machineIds].reverse());
    const settings = await get("/api/settings/program");
    expect(settings.body.templates.find((t: any) => t.id === repeatedPlan).exercises.map((e: any) => e.exerciseId)).toEqual(machineIds);
  });

  it("archives the owner's last plan without losing sessions, recreating it on seed or allowing stale starts", async () => {
    const owner = `Bearer ${jwt.sign({ sub: otherUid }, secret)}`;
    const client = request(api.app);
    const path = `/api/settings/workouts/${foreignId}`;
    const start = (restartSessionId?: string) => client.post("/api/workouts/start").set("Authorization", owner)
      .send({ templateId: foreignId, restartSessionId, clientMutationId: crypto.randomUUID() });
    const record = (workout: any) => client.post(`/api/workouts/${workout.id}/sets`).set("Authorization", owner)
      .send({ workoutExerciseId: workout.exercises[0].id, setNumber: 1, weight: 25, reps: 10, clientMutationId: crypto.randomUUID() });
    expect((await client.delete(path).set("Authorization", `Bearer ${token}`)).status).toBe(404);
    const completed = (await start()).body;
    expect((await record(completed)).status).toBe(201);
    expect((await client.post(`/api/workouts/${completed.id}/finish`).set("Authorization", owner).send({})).status).toBe(200);
    const first = (await start()).body;
    const current = (await start(first.id)).body;
    expect(current.id).not.toBe(first.id);
    expect((await record(current)).status).toBe(201);

    const removed = await client.delete(path).set("Authorization", owner);
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject({ templates: [], assignments: [], preferredWeekdays: [] });
    const archived = await api.db.orm.public.WorkoutTemplate.where({ id: foreignId }).firstOrThrow();
    expect(archived.archived).toBe(true);
    expect(await createStarterTemplateIfMissing(api.db, archived.programId)).toBeNull();
    const dashboard = await client.get("/api/dashboard").set("Authorization", owner);
    expect(dashboard.body).toMatchObject({ template: null, templates: [], nextWorkout: null });
    expect((await start()).status).toBe(404);
    expect((await start(current.id)).status).toBe(404);
    const draft = { name: "default", exercises: [entry(machineIds[1])] };
    expect((await client.patch(path).set("Authorization", owner).send(draft)).status).toBe(404);
    expect((await client.patch("/api/settings/program").set("Authorization", owner)
      .send({ assignments: [{ weekday: 0, templateId: foreignId }] })).status).toBe(400);
    const recreated = await client.post("/api/settings/workouts").set("Authorization", owner).send(draft);
    expect(recreated.status).toBe(201);
    expect(recreated.body.templates).toHaveLength(1);
    expect(recreated.body.templates[0].id).not.toBe(foreignId);
    const active = await client.get("/api/workouts/active").set("Authorization", owner);
    expect(active.body).toMatchObject({ id: current.id, template: { archived: true } });
    expect(active.body.exercises[0].sets[0].weight).toBe(25);
    const history = await client.get("/api/history").set("Authorization", owner);
    expect(history.body[0]).toMatchObject({ id: completed.id, templateId: foreignId });
    expect(history.body[0].exercises[0].sets[0].weight).toBe(25);
  });

});
