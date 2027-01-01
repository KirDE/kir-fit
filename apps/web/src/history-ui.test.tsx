// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guestApi } from "./guest";
import { History } from "./main";

const post = (path: string, data = {}) => guestApi(path, { method: "POST", body: JSON.stringify(data) });

describe("workout history menu", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("kirfit_guest", "1");
    localStorage.setItem("kirfit_language", "ru");
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("disables export when the only workout is active", async () => {
    await post("/workouts/start");
    render(<History resume={vi.fn()} />);
    fireEvent.click(await screen.findByLabelText("Меню истории"));
    expect(screen.getByRole("button", { name: "Экспорт" }).hasAttribute("disabled")).toBe(true);
  });

  it.each([
    ["ru", "Меню истории", "Экспорт", "Скачать все завершённые тренировки в формате JSON",
      "Идёт экспорт…", "Не удалось экспортировать историю тренировок. Попробуйте ещё раз."],
    ["de", "Verlaufsmenü", "Exportieren", "Alle abgeschlossenen Trainings als JSON herunterladen",
      "Export läuft…", "Der Trainingsverlauf konnte nicht exportiert werden. Bitte erneut versuchen."],
    ["en", "History menu", "Export", "Download all completed workouts as JSON",
      "Exporting…", "Could not export workout history. Try again."],
  ])("localizes the export action, progress and failure in %s", async (language, menuLabel, name, hint, progress, error) => {
    localStorage.setItem("kirfit_language", language);
    localStorage.removeItem("kirfit_guest");
    const fetch = vi.fn(async (url: string) => {
      if (url === "/api/workouts/active") return Response.json(null);
      if (url === "/api/history") return Response.json([{
        id: "recent", status: "completed", startedAt: "2026-01-01T10:00:00Z",
        exercises: [], summary: { durationMinutes: 10, setCount: 0, volume: 0 },
      }]);
      return Response.json({ error: "Unavailable" }, { status: 503 });
    });
    vi.stubGlobal("fetch", fetch);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<History resume={vi.fn()} />);
    const menu = await screen.findByLabelText(menuLabel);
    fireEvent.click(menu);
    const action = screen.getByRole("button", { name });
    expect(action.title).toBe(hint);
    fireEvent.click(action);
    expect(screen.getByRole("status").textContent).toBe(progress);
    expect((await screen.findByRole("alert")).textContent).toBe(error);
    expect(fetch).toHaveBeenCalledWith("/api/history/export", expect.anything());
    expect(click).not.toHaveBeenCalled();
    fireEvent.click(menu);
    expect(screen.getByRole("button", { name }).hasAttribute("disabled")).toBe(false);
  });

  it("downloads completed guest workouts with English names from the ellipsis menu", async () => {
    const first = await post("/workouts/start");
    await post(`/workouts/${first.id}/finish`);
    const second = await post("/workouts/start");
    await post(`/workouts/${second.id}/sets`, {
      workoutExerciseId: second.exercises[0].id, setNumber: 1, weight: 42.5, reps: 10,
    });
    await post(`/workouts/${second.id}/finish`);
    await post("/workouts/start");

    const createObjectURL = vi.fn((_file: Blob) => "blob:history");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<History resume={vi.fn()} />);
    const menu = await screen.findByLabelText("Меню истории");
    expect(menu.closest("details")?.open).toBe(false);
    fireEvent.click(menu);
    fireEvent.click(screen.getByRole("button", { name: "Экспорт" }));
    expect(menu.closest("details")?.open).toBe(false);
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    const link = click.mock.contexts[0] as HTMLAnchorElement;
    expect(link.download).toMatch(/^kir-fit-workout-history-\d{4}-\d{2}-\d{2}\.json$/);
    expect(link.href).toBe("blob:history");
    const file = createObjectURL.mock.calls[0][0];
    expect(file.type).toContain("application/json");
    const reader = new FileReader();
    const text = new Promise<string>((resolve) => {
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(file);
    });
    const data = JSON.parse(await text);
    expect(data.workouts.map((item: any) => item.id)).toEqual([second.id, first.id]);
    expect(data.workouts[0].exercises).toMatchObject([{
      name: "Seated Leg Press", measurementUnit: "kg",
      sets: [{ setNumber: 1, weight: 42.5, reps: 10, rir: null }],
    }]);
    expect(data.workouts[1].exercises).toEqual([]);
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith("blob:history"), { timeout: 2000 });
  });
});
