import { BigNumber } from "@prisma/orm-postgres/runtime";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";
import request from "supertest";

describe.skipIf(!process.env.DATABASE_URL)("opt-in workout catalogue", () => {
  const suffix = `catalog-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const secret = "catalog-integration-test-secret-32-characters";
  let api: typeof import("./server.js");
  let uid: string, token: string, otherToken: string, templateId: string, sessionId: string;
  const createdModels: string[] = [];
  const baseId = `${suffix}-base`, extraId = `${suffix}-extra`, archivedId = `${suffix}-archived`;
  const testModel = (id: string) => ({
    id, nameEn: id, nameDe: id, description: "Test equipment", instructions: "Controlled motion",
    targetMuscles: [], equipmentType: "machine", exerciseType: "isolation", defaultSets: 2,
    minReps: 8, maxReps: 12, defaultRestSeconds: 90, defaultIncrement: new BigNumber(2.5), archived: id === archivedId,
  });
  const call = (path: string, auth = token) => request(api.app).post(path).set("Authorization", `Bearer ${auth}`);
  beforeAll(async () => {
    process.env.NODE_ENV = "test"; process.env.JWT_SECRET = secret;
    process.env.UPLOAD_DIR = `/tmp/kir-fit-catalog-test-${suffix}`;
    process.env.OPENAI_API_KEY = "";
    api = await import("./server.js");
    const user = await api.db.orm.public.User.create({username: suffix,
displayName: "Catalogue test"});
    uid = user.id; token = jwt.sign({ sub: uid }, secret); otherToken = jwt.sign({ sub: `other-${suffix}` }, secret);
    await api.db.orm.public.Exercise.createAll([baseId, extraId, archivedId].map(testModel));
    const program = await api.db.orm.public.WorkoutProgram.create({userId: uid,
name: suffix,
preferredWeekdays: [1]});
    const template = await api.db.orm.public.WorkoutTemplate.create({programId: program.id,
name: suffix,
exercises: q=>q.create({exerciseId: baseId,
sortOrder: 1,
sets: 2,
minReps: 8,
maxReps: 12,
restSeconds: 90,
increment: new BigNumber(2.5)})});
    templateId = template.id;
    const start = await call("/api/workouts/start").send({ templateId, clientMutationId: crypto.randomUUID() });
    expect(start.status).toBe(201); sessionId = start.body.id;
    expect(start.body.exercises.map((e: any) => e.exercise.id)).toEqual([baseId]);
  });
  afterAll(async () => {
    if (!uid) return;
    await api.db.orm.public.WorkoutSession.where({userId: uid}).deleteAndCount();
    await api.db.orm.public.WorkoutTemplateExercise.where(r=>r.template.some(t=>t.program.some({ userId: uid }))).deleteAndCount();
    await api.db.orm.public.WorkoutTemplate.where(r=>r.program.some({ userId: uid })).deleteAndCount();
    await api.db.orm.public.WorkoutProgram.where({userId: uid}).deleteAndCount();
    await api.db.orm.public.Exercise.where(r=>r.id.in([baseId, extraId, archivedId, ...createdModels])).deleteAndCount();
    await api.db.orm.public.User.where({id: uid}).deleteFirst(); await api.db.close();
  });
  it("rejects foreign sessions, archived equipment and unknown models", async () => {
    expect((await call(`/api/workouts/${sessionId}/exercises`, otherToken).send({ exerciseId: extraId })).status).toBe(404);
    expect((await call(`/api/workouts/${sessionId}/exercises`).send({ exerciseId: archivedId })).status).toBe(404);
    expect((await call(`/api/workouts/${sessionId}/exercises`).send({ exerciseId: "missing" })).status).toBe(404);
  });
  it("serializes concurrent additions and retries without modifying the template", async () => {
    const results = await Promise.all(Array.from({ length: 3 }, () => call(`/api/workouts/${sessionId}/exercises`).send({ exerciseId: extraId })));
    for (const result of results) {
      expect(result.status).toBe(200); expect(result.body.exercises).toHaveLength(2);
      expect(result.body.exercises.map((e: any) => e.exercise.id)).toEqual([baseId, extraId]);
    }
    expect(await api.db.orm.public.WorkoutTemplateExercise.where({templateId}).aggregate(a=>({total:a.count()})).then(r=>r.total)).toBe(1);
  });
  it("logs sets and changes settings for an ad-hoc machine without adding a template row", async () => {
    const exercise = await api.db.orm.public.WorkoutExercise.where({sessionId,exerciseId: extraId}).firstOrThrow();
    const settings = await request(api.app).patch(`/api/workouts/${sessionId}/exercises/${exercise.id}/settings`)
      .set("Authorization", `Bearer ${token}`).send({ plannedSets: 3, restSeconds: 120, increment: 5, measurementUnit: "kg", customName: "Extra machine", notes: "Seat 3" });
    expect(settings.status).toBe(200);
    const saved = await call(`/api/workouts/${sessionId}/sets`).send({ workoutExerciseId: exercise.id, setNumber: 1, weight: 20, reps: 10, clientMutationId: crypto.randomUUID() });
    expect(saved.status).toBe(201);
    expect(await api.db.orm.public.WorkoutTemplateExercise.where({templateId}).aggregate(a=>({total:a.count()})).then(r=>r.total)).toBe(1);
    expect((await call(`/api/workouts/${sessionId}/finish`).send({})).status).toBe(200);
    const next = await call("/api/workouts/start").send({ templateId, clientMutationId: crypto.randomUUID() });
    expect(next.status).toBe(201); expect(next.body.exercises.map((e: any) => e.exercise.id)).toEqual([baseId]);
    expect((await call(`/api/workouts/${sessionId}/exercises`).send({ exerciseId: extraId })).status).toBe(404);
  });
  it("removes only owned active-session snapshots and their sets, leaving templates intact", async () => {
    const active = await api.db.orm.public.WorkoutSession.where({userId: uid,status: "active"}).include("exercises").firstOrThrow();
    const target = active.exercises[0];
    const remove = (sid: string, eid: string, auth = token) => request(api.app).delete(`/api/workouts/${sid}/exercises/${eid}`).set("Authorization", `Bearer ${auth}`);
    expect((await remove(active.id, target.id, otherToken)).status).toBe(404);
    expect((await remove(sessionId, target.id)).status).toBe(404);
    expect((await remove(active.id, "missing")).status).toBe(200);
    // Hold the foreign-key lock until the grid removal is waiting on this insert.
    let pendingRemoval!: Promise<request.Response>;
    await api.db.transaction(async (tx) => {
      await tx.orm.public.WorkoutSet.create({workoutExerciseId: target.id,
setNumber: 1,
weight: new BigNumber(30),
reps: 8,
clientMutationId: crypto.randomUUID()});
      pendingRemoval = remove(active.id, target.id).query({ onlyIfEmpty: true }).then((response) => response);
      await vi.waitFor(async () => {
        const waiting = await tx.query(tx.raw.sql`
          SELECT pid FROM pg_locks
          WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`.returnsRow({pid:"pg/int4@1"}).build());
        expect(waiting.length).toBeGreaterThan(0);
      }, { timeout: 2000 });
    });
    const guarded = await pendingRemoval;
    expect(guarded.status).toBe(200);
    expect(guarded.body.exercises[0].sets).toHaveLength(1);
    const removed = await remove(active.id, target.id);
    expect(removed.status).toBe(200);
    expect(removed.body.exercises).toEqual([]);
    expect(await api.db.orm.public.WorkoutSet.where({workoutExerciseId: target.id}).aggregate(a=>({total:a.count()})).then(r=>r.total)).toBe(0);
    expect(await api.db.orm.public.WorkoutTemplateExercise.where({templateId}).aggregate(a=>({total:a.count()})).then(r=>r.total)).toBe(1);
    const retried = await remove(active.id, target.id);
    expect(retried.status).toBe(200);
    expect(retried.body.exercises).toEqual(removed.body.exercises);
    expect((await call(`/api/workouts/${active.id}/finish`).send({})).status).toBe(200);
    const next = await call("/api/workouts/start").send({ templateId, clientMutationId: crypto.randomUUID() });
    expect(next.body.exercises.map((e: any) => e.exercise.id)).toEqual([baseId]);
    // The earlier completed ad-hoc machine and its recorded set remain intact.
    expect(await api.db.orm.public.WorkoutExercise.where({sessionId,exerciseId: extraId}).aggregate(a=>({total:a.count()})).then(r=>r.total)).toBe(1);
  });
  it("lists only personally logged completed-session machines, retaining archived history", async () => {
    await api.db.orm.public.Exercise.where({id: extraId}).updateFirst({archived: true});
    const result = await request(api.app).get("/api/exercises/history").set("Authorization", `Bearer ${token}`);
    expect(result.status).toBe(200);
    expect(result.body.map((item: any) => item.id)).toEqual([extraId]);
    const other = await request(api.app).get("/api/exercises/history").set("Authorization", `Bearer ${otherToken}`);
    expect(other.status).toBe(200); expect(other.body).toEqual([]);
    const progress = await request(api.app).get(`/api/exercises/${extraId}/progress`).set("Authorization", `Bearer ${token}`);
    expect(progress.body.history).toHaveLength(1);
    expect(progress.body.history[0].weight).toBe(20);
  });

  it("swaps only unstarted snapshots, retaining the target load history even under concurrent logging", async () => {
    const life = "lateral-raise", techno = "tg900-delts-machine";
    // CI runs migrations without a seed. Leave pre-existing catalogue rows untouched.
    const inserted = await api.db.orm.public.Exercise.select("id").createAll([life, techno].map(testModel),{onConflict:"skip"});
    createdModels.push(...inserted.map((item) => item.id));
    const prescription = { sortOrder: 2, plannedSets: 5, minReps: 6, maxReps: 9, restSeconds: 135 };
    const prior = await api.db.orm.public.WorkoutSession.include("exercises",q=>q.include("sets")).create({userId: uid,
templateId,
status: "completed",
finishedAt: new Date(),
clientMutationId: crypto.randomUUID(),
exercises: q=>q.create({...prescription,
exerciseId: techno,
exerciseNameSnapshot: "Delts Machine",
plannedSets: 2,
restSeconds: 60,
increment: new BigNumber(1),
measurementUnit: "units",
notes: "Pin 4",
sets: q=>q.create({setNumber: 1,
weight: new BigNumber(8),
reps: 12,
rir: 2,
clientMutationId: crypto.randomUUID()})})});
    const active = await call("/api/workouts/start").send({ templateId, clientMutationId: crypto.randomUUID() });
    expect(active.status).toBe(201);
    const sid = active.body.id;
    const source = await api.db.orm.public.WorkoutExercise.create({...prescription,
sessionId: sid,
exerciseId: life,
exerciseNameSnapshot: "Lateral Raise",
increment: new BigNumber(2.5),
measurementUnit: "kg",
lastWeight: new BigNumber(35),
customName: "Original",
notes: "Seat 2"});
    const swap = (replaceId: string, exerciseId: string, auth = token) =>
      call(`/api/workouts/${sid}/exercises`, auth).send({ replaceId, exerciseId });
    expect((await swap(source.id, techno, otherToken)).status).toBe(404);
    expect((await swap(active.body.exercises[0].id, techno)).status).toBe(409);
    const result = await swap(source.id, techno);
    expect(result.status).toBe(200);
    expect(result.body.exercises).toHaveLength(2);
    const replacement = result.body.exercises[1];
    expect(replacement.id).not.toBe(source.id);
    expect(replacement).toMatchObject({
      ...prescription, exerciseId: techno, increment: 1, measurementUnit: "units",
      lastWeight: 8, lastReps: 12, lastRir: 2, customName: null, notes: "Pin 4", sets: [],
    });
    // The FK lock must make the swap wait until the competing set is visible.
    let pending!: Promise<request.Response>;
    await api.db.transaction(async (tx) => {
      await tx.orm.public.WorkoutSet.create({workoutExerciseId: replacement.id,
setNumber: 1,
weight: new BigNumber(9),
reps: 8,
clientMutationId: crypto.randomUUID()});
      pending = swap(replacement.id, life).then((response) => response);
      await vi.waitFor(async () => {
        const waiting = await tx.query(tx.raw.sql`
          SELECT pid FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`.returnsRow({pid:"pg/int4@1"}).build());
        expect(waiting.length).toBeGreaterThan(0);
      }, { timeout: 2000 });
    });
    expect((await pending).status).toBe(409);
    expect(await api.db.orm.public.WorkoutExercise.where({id: replacement.id}).include("sets").first()).toMatchObject({ exerciseId: techno, sets: [{ reps: 8 }] });
    expect(await api.db.orm.public.WorkoutSession.where({id: prior.id}).include("exercises",q=>q.include("sets")).first()).toEqual(prior);
    expect(await api.db.orm.public.WorkoutTemplateExercise.where({templateId}).aggregate(a=>({total:a.count()})).then(r=>r.total)).toBe(1);
  });
});
