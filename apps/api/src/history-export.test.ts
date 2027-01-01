import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";
import type { Request, Response } from "express";
import { Prisma } from "@prisma/client";

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock("./database.js", () => ({
  prisma: { workoutSession: { findMany }, $disconnect: vi.fn() },
}));

describe("workout history export", () => {
  const secret = "history-export-test-secret-at-least-32-characters";
  let api: typeof import("./server.js");

  beforeAll(async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("JWT_SECRET", secret);
    vi.stubEnv("UPLOAD_DIR", "/tmp/kir-fit-history-test-uploads");
    api = await import("./server.js");
  });
  afterAll(() => vi.unstubAllEnvs());

  it("requests every completed workout for the signed-in user and exports only history data", async () => {
    const startedAt = new Date("2026-12-01T10:00:00Z");
    const finishedAt = new Date("2026-12-01T10:30:00Z");
    findMany.mockResolvedValue(Array.from({ length: 101 }, (_, index) => ({
      id: String(index), startedAt, finishedAt, template: { name: "Upper body" },
      exercises: [{
        exercise: { id: "press", nameEn: "Chest Press", nameDe: "Brustpresse" },
        measurementUnit: "kg", customName: "Gym A",
        sets: [{
          setNumber: 1, weight: new Prisma.Decimal("22.50"), reps: 8, rir: 0,
          completedAt: finishedAt, clientMutationId: "internal",
        }],
      }],
    })));
    const req = { headers: { authorization: `Bearer ${jwt.sign({ sub: "owner" }, secret)}` } };
    const res = { json: vi.fn(), set: vi.fn() };
    const next = vi.fn();
    const route = api.app.router.stack.find((layer: any) => layer.route?.path === "/api/history/export")!.route!;
    for (const layer of route.stack) await layer.handle(req as Request, res as unknown as Response, next);
    expect(next).toHaveBeenCalledExactlyOnceWith();
    const [query] = findMany.mock.calls[0];
    expect(query.where).toEqual({ userId: "owner", status: "completed" });
    expect(query.take).toBeUndefined();
    const rows = JSON.parse(JSON.stringify(res.json.mock.calls[0][0]));
    expect(rows).toHaveLength(101);
    expect(rows[100]).toEqual({
      id: "100", name: "Upper body", startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(),
      summary: { durationMinutes: 30, exerciseCount: 1, setCount: 1, volume: 180 },
      exercises: [{
        exerciseId: "press", name: "Chest Press", customName: "Gym A", measurementUnit: "kg",
        sets: [{ setNumber: 1, weight: 22.5, reps: 8, rir: 0, completedAt: finishedAt.toISOString() }],
      }],
    });
  });
});
