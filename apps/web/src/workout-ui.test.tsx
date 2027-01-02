// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App, Workout } from "./main";
import { ExerciseGuide } from "./ExerciseGuide";
import { guestApi } from "./guest";
import { queue } from "./offline";
import type { Exercise } from "./types";

describe("active workout menu", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("kirfit_guest", "1");
    localStorage.setItem("kirfit_language", "en");
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("starts the only available workout without showing an alternative", async () => {
    const planned = (await guestApi("/dashboard")).template;
    render(<App />);
    const start = await screen.findByRole("button", { name: "Start workout" });
    expect(screen.queryByLabelText("Start another workout")).toBeNull();
    fireEvent.click(start);
    await screen.findByLabelText("Workout menu");
    expect((await guestApi("/workouts/active")).templateId).toBe(planned.id);
  });

  it("starts an unassigned workout without changing the schedule and resumes it without the picker", async () => {
    const { templates, assignments } = await guestApi("/settings/program");
    const created = await guestApi("/settings/workouts", {
      method: "POST",
      body: JSON.stringify({ name: "Upper", exercises: [templates[0].exercises[0]] }),
    });
    const { unmount } = render(<App />);
    fireEvent.click(await screen.findByLabelText("Start another workout"));
    expect(screen.queryByRole("button", { name: templates[0].name })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Upper" }));
    await screen.findByLabelText("Workout menu");
    const active = await guestApi("/workouts/active");
    expect(active.templateId).toBe(created.templates[1].id);
    expect((await guestApi("/settings/program")).assignments).toEqual(assignments);

    unmount();
    render(<App />);
    const resume = await screen.findByRole("button", { name: "Continue workout" });
    expect(screen.queryByLabelText("Start another workout")).toBeNull();
    fireEvent.click(resume);
    await screen.findByLabelText("Workout menu");
    expect((await guestApi("/workouts/active")).id).toBe(active.id);
  });

  it("can continue and finish an archived plan's active workout but cannot restart it", async () => {
    const active = await guestApi("/workouts/start", { method: "POST" });
    await guestApi(`/settings/workouts/${active.templateId}`, { method: "DELETE" });
    render(<Workout done={vi.fn()} />);
    fireEvent.click(await screen.findByLabelText("Workout menu"));
    expect(screen.queryByRole("button", { name: "Restart workout" })).toBeNull();
    expect(screen.getByRole("button", { name: "Finish workout" })).toBeTruthy();
    expect((await guestApi("/workouts/active")).id).toBe(active.id);
  });

  it("shows a localized XPress video on the workout card and in its technique view", async () => {
    const active = await guestApi("/workouts/start", { method: "POST" });
    for (const exerciseId of ["xpress-standing-calf-raise", "xpress-calf-raise"]) {
      await guestApi(`/workouts/${active.id}/exercises`, {
        method: "POST", body: JSON.stringify({ exerciseId }),
      });
    }
    localStorage.setItem("kirfit_language", "ru");
    localStorage.setItem("kirfit_exercise_name_language", "en");
    render(<Workout done={vi.fn()} />);
    const standing = await screen.findByRole("button", { name: /Standing Calf Raise · BodyCraft XPress/ });
    expect(standing.querySelector("img")?.getAttribute("src")).toBe("/exercise-images/xpress-standing-calf-raise.webp");
    fireEvent.click(screen.getByRole("button", { name: /Leg Press Calf Raise · BodyCraft XPress/ }));
    const link = screen.getByRole("link", { name: "Смотреть на YouTube" });
    expect(link.textContent).toBe("");
    expect(link.querySelector("svg")).toBeTruthy();
    expect(link.getAttribute("href")).toBe("https://youtu.be/SpGFc3tVyLo");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    fireEvent.click(screen.getByRole("button", { name: "Leg Press Calf Raise — enlarge" }));
    const guide = within(screen.getByRole("dialog", { name: "Leg Press Calf Raise" }));
    expect(guide.getByRole("img").getAttribute("src")).toBe("/exercise-images/xpress-calf-raise.webp");
    expect(guide.getByRole("link").getAttribute("href")).toBe(link.getAttribute("href"));
    expect(guide.getByRole("link").textContent).toBe("");
    expect(guide.getByText(/дополнительный модуль для жима ногами/)).toBeTruthy();
    expect(guide.getByText(/голеностопных суставах/)).toBeTruthy();
  });

  it("uses a 1–20 level scale for an XPress addition and logs the selected level", async () => {
    const active = await guestApi("/workouts/start", { method: "POST" });
    const updated = await guestApi(`/workouts/${active.id}/exercises`, {
      method: "POST", body: JSON.stringify({ exerciseId: "xpress-leg-press" }),
    });
    expect(updated.exercises.at(-1)).toMatchObject({ measurementUnit: "units", increment: 1 });
    render(<Workout done={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: /Leg Press · BodyCraft XPress/ }));
    const levels = within(screen.getByRole("group", { name: "Level" }));
    const slider = levels.getByRole<HTMLInputElement>("slider", { name: "Level" });
    expect([slider.min, slider.max, slider.step, slider.value]).toEqual(["1", "20", "1", "1"]);
    expect(levels.getByRole<HTMLButtonElement>("button", { name: "−" }).disabled).toBe(true);
    fireEvent.click(levels.getByRole("button", { name: "+" }));
    expect(slider.value).toBe("2");
    fireEvent.change(slider, { target: { value: "20" } });
    expect(levels.getByRole<HTMLButtonElement>("button", { name: "+" }).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /Complete set/ }));
    await screen.findByText(/Level 20 ×/);
    expect((await guestApi("/workouts/active")).exercises.at(-1).sets[0].weight).toBe(20);
  });

  it("shows a shared XPress tennis video and omits unavailable guide content", async () => {
    const catalogue: Exercise[] = await guestApi("/exercises");
    const guide = (id: string) => <ExerciseGuide exercise={catalogue.find((entry) => entry.id === id)!} />;
    localStorage.setItem("kirfit_language", "de");
    const { container, rerender } = render(guide("xpress-tennis-backhand"));
    expect(screen.getByRole("link", { name: "Tennisschlag auf YouTube" }).getAttribute("href"))
      .toBe("https://youtu.be/XBOkIbIKQNw");
    expect(screen.getByText(/Tennis-Rückhand/)).toBeTruthy();
    for (const id of ["xpress-baseball-throw", "xpress-standing-calf-raise", "xpress-bowling"]) {
      rerender(guide(id));
      expect(screen.getByRole("link", { name: "Auf YouTube ansehen" })).toBeTruthy();
      expect(container.querySelector("p")).toBeNull();
    }
    rerender(guide("xpress-hockey-slap-shot"));
    expect(container.childElementCount).toBe(0);
    rerender(guide("leg-press"));
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("allows an incomplete workout to be finished from the overflow menu", async () => {
    const done = vi.fn();
    render(<Workout done={done} />);

    await screen.findByText(/0 \/ \d+ completed/);
    const finishButtons = screen.getAllByRole("button", {
      name: "Finish workout",
    });
    expect(finishButtons).toHaveLength(1);
    expect(finishButtons[0].closest("details.workout-menu")).not.toBeNull();

    fireEvent.click(screen.getByLabelText("Workout menu"));
    fireEvent.click(finishButtons[0]);

    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText("Finish this workout? You can resume it from today's history.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Finish workout" }));

    await waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(await guestApi("/workouts/active")).toBeNull();
    const history: any[] = await guestApi("/history");
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      status: "completed",
      summary: { setCount: 0 },
    });
  });
  it("removes a logged machine only after confirmation and preserves future workouts", async () => {
    render(<Workout done={vi.fn()} />);
    const grid = await screen.findByLabelText("Exercises");
    const first = within(grid).getAllByRole("button")[0];
    const name = first.getAttribute("aria-label")!;
    fireEvent.click(first);
    const active: any = await guestApi("/workouts/active");
    await guestApi(`/workouts/${active.id}/sets`, { method: "POST", body: JSON.stringify({ workoutExerciseId: active.exercises[0].id, setNumber: 1, weight: 20, reps: 8 }) });
    fireEvent.click(screen.getByLabelText("Machine menu"));
    fireEvent.click(screen.getByRole("button", { name: "Remove machine" }));
    let dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText(/recorded sets/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect((await guestApi("/workouts/active") as any).exercises).toHaveLength(8);
    fireEvent.click(screen.getByLabelText("Machine menu"));
    fireEvent.click(screen.getByRole("button", { name: "Remove machine" }));
    dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove machine" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(within(screen.getByLabelText("Exercises")).queryByRole("button", { name })).toBeNull();
    expect((await guestApi("/workouts/active") as any).exercises).toHaveLength(7);
    await guestApi(`/workouts/${active.id}/finish`, { method: "POST", body: "{}" });
    const next: any = await guestApi("/workouts/start", { method: "POST", body: JSON.stringify({ clientMutationId: crypto.randomUUID() }) });
    expect(next.exercises).toHaveLength(8);
  });

  it("dismisses overflow menus outside and on Escape but keeps inside interactions working", async () => {
    render(<Workout done={vi.fn()} />);
    const grid = await screen.findByLabelText("Exercises");
    fireEvent.click(within(grid).getAllByRole("button")[0]);
    for (const label of ["Workout menu", "Machine menu", "RIR"]) {
      const summary = screen.getByLabelText(label);
      const details = summary.closest("details")!;
      details.open = true;
      fireEvent.pointerDown(summary);
      expect(details.open).toBe(true);
      fireEvent.pointerDown(document.body);
      expect(details.open).toBe(false);
      details.open = true;
      fireEvent.keyDown(document, { key: "Escape" });
      expect(details.open).toBe(false);
      expect(document.activeElement).toBe(summary);
    }
    const rir = screen.getByLabelText("RIR").closest("details")!;
    rir.open = true;
    fireEvent.click(within(rir).getByRole("button", { name: "2" }));
    expect(rir.open).toBe(false);
    expect(screen.getByText("RIR 2")).toBeTruthy();
  });

  it("handles removing the final machine and still allows finishing", async () => {
    const active: any = await guestApi("/workouts/start", { method: "POST", body: JSON.stringify({ clientMutationId: crypto.randomUUID() }) });
    for (const exercise of active.exercises.slice(1)) await guestApi(`/workouts/${active.id}/exercises/${exercise.id}`, { method: "DELETE" });
    render(<Workout done={vi.fn()} />);
    const grid = await screen.findByLabelText("Exercises");
    fireEvent.click(within(grid).getAllByRole("button")[0]);
    fireEvent.click(screen.getByLabelText("Machine menu"));
    fireEvent.click(screen.getByRole("button", { name: "Remove machine" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove machine" }));
    await screen.findByText("0 / 0 completed");
    expect((await guestApi("/workouts/active") as any).exercises).toHaveLength(0);
    expect(screen.getAllByRole("button", { name: "Finish workout" })).toHaveLength(2);
  });

  it("opens the selected machine, keeps carousel navigation and returns to the grid", async () => {
    render(<Workout done={vi.fn()} />);
    const grid = await screen.findByLabelText("Exercises");
    const tiles = within(grid).getAllByRole("button");
    const names = tiles.map((tile) => tile.querySelector(".workout-machine-name")!.textContent!);
    expect(tiles[0].getAttribute("aria-label")).toMatch(/0 \/ 3 sets/i);
    expect(tiles.length).toBeGreaterThan(2);
    expect(screen.queryByRole("button", { name: "Exercise settings" })).toBeNull();
    fireEvent.click(tiles[1]);
    expect(screen.getByRole("heading", { name: names[1], level: 1 })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next exercise" }));
    expect(screen.getByRole("heading", { name: names[2], level: 1 })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(screen.getByRole("heading", { name: names[1], level: 1 })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Exercises" }));
    expect(within(screen.getByLabelText("Exercises")).getAllByRole("button")).toHaveLength(tiles.length);
  });

  it("keeps catalogue controls out of the normal overview", async () => {
    render(<Workout done={vi.fn()} />);
    const grid = await screen.findByLabelText("Exercises");
    expect(within(grid).getAllByRole("button")).toHaveLength(8);
    expect(screen.queryByRole("button", { name: /Add exercise/ })).toBeNull();
  });

  function editOverview() {
    const menu = screen.getByLabelText("Workout menu").closest("details")!;
    fireEvent.click(within(menu).getByLabelText("Workout menu"));
    fireEvent.click(within(menu).getByRole("button", { name: "Edit" }));
  }

  it("uses the saved series for additions but only offers other-brand alternatives for unstarted machines", async () => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    localStorage.setItem("kirfit_machine_series", "Technogym Selection 900");
    const active = await guestApi("/workouts/start", { method: "POST" });
    await guestApi(`/workouts/${active.id}/sets`, {
      method: "POST", body: JSON.stringify({ workoutExerciseId: active.exercises[0].id, setNumber: 1, weight: 45, reps: 10 }),
    });
    render(<Workout done={vi.fn()} />);
    await screen.findByLabelText("Exercises");
    editOverview();
    expect(screen.queryByRole("button", { name: /Replace machine: Seated Leg Press/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add exercise" }));
    const picker = within(screen.getByRole("dialog", { name: "Add exercise" }));
    expect(picker.getByRole<HTMLSelectElement>("combobox").value).toBe("Technogym Selection 900");
    expect((await picker.findByRole("button", { name: "Hip Thrust" })).querySelector("img")?.getAttribute("src"))
      .toBe("/exercise-images/tg900-hip-thrust.webp");
    fireEvent.change(picker.getByRole("combobox"), { target: { value: "Life Fitness Insignia" } });
    fireEvent.click(picker.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: /Replace machine: Lat Pulldown/ }));
    const swap = within(screen.getByRole("dialog", { name: "Replace machine" }));
    fireEvent.click(await swap.findByRole("button", { name: "Lat Machine · Technogym Selection 900" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const updated = await guestApi("/workouts/active");
    expect(updated.exercises[0].sets[0].weight).toBe(45);
    expect(updated.exercises[2]).toMatchObject({ exercise: { id: "tg900-lat-machine" }, lastWeight: null });
    expect(localStorage.getItem("kirfit_machine_series")).toBe("Life Fitness Insignia");
    expect((await guestApi("/settings/program")).templates[0].exercises[2].exerciseId).toBe("lat-pulldown");
  });

  it("only offers Edit in the overview menu and only removes unstarted exercises", async () => {
    const active: any = await guestApi("/workouts/start", { method: "POST" });
    for (const [index, count] of [3, 1].entries()) {
      for (let setNumber = 1; setNumber <= count; setNumber++) {
        await guestApi(`/workouts/${active.id}/sets`, {
          method: "POST", body: JSON.stringify({ workoutExerciseId: active.exercises[index].id, setNumber, weight: 20, reps: 8 }),
        });
      }
    }
    render(<Workout done={vi.fn()} />);
    const grid = await screen.findByLabelText("Exercises");
    expect(within(grid).getAllByRole("button")).toHaveLength(7);
    expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(1);
    fireEvent.click(within(grid).getAllByRole("button")[0]);
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Exercises" }));

    editOverview();
    expect(screen.getByText("This workout only")).toBeTruthy();
    expect(screen.getByText("Seated Leg Press")).toBeTruthy();
    expect(screen.getByText("Chest Press")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Remove machine: (Seated Leg Press|Chest Press)/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: /Remove machine:/ })).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "Remove machine: Lat Pulldown" }));
    await waitFor(() => expect(screen.queryByText("Lat Pulldown")).toBeNull());
    expect(screen.getByText("This workout only")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByText("1 / 7 completed")).toBeTruthy();
    expect(screen.queryByText("Seated Leg Press")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add exercise" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove machine/ })).toBeNull();
    expect((await guestApi("/workouts/active") as any).exercises.slice(0, 2).map((e: any) => e.sets.length)).toEqual([3, 1]);
  });

  it("keeps an exercise if a set arrives after opening the editor", async () => {
    render(<Workout done={vi.fn()} />);
    await screen.findByLabelText("Exercises");
    editOverview();
    const active: any = await guestApi("/workouts/active");
    await guestApi(`/workouts/${active.id}/sets`, {
      method: "POST", body: JSON.stringify({ workoutExerciseId: active.exercises[0].id, setNumber: 1, weight: 20, reps: 8 }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove machine: Seated Leg Press" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/recorded sets/);
    expect(screen.queryByRole("button", { name: "Remove machine: Seated Leg Press" })).toBeNull();
    expect((await guestApi("/workouts/active") as any).exercises[0].sets).toHaveLength(1);
  });

  it("searches available photos by the displayed name and appends only to the current workout", async () => {
    // jsdom does not implement native modal dialog methods.
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    localStorage.setItem("kirfit_exercise_name_language", "ru");
    render(<Workout done={vi.fn()} />);
    await screen.findByLabelText("Exercises");
    const active: any = await guestApi("/workouts/active");
    const plan = await guestApi("/settings/program");
    editOverview();
    fireEvent.click(screen.getByRole("button", { name: "Remove machine: Жим ногами сидя" }));
    await waitFor(() => expect(screen.queryByText("Жим ногами сидя")).toBeNull());
    const add = screen.getByRole("button", { name: "Add exercise" });
    fireEvent.click(add);
    const picker = within(screen.getByRole("dialog", { name: "Add exercise" }));
    await picker.findByRole("button", { name: "Жим ногами сидя" });
    expect(picker.queryByText("Жим от груди")).toBeNull();
    const search = picker.getByRole("searchbox", { name: "Search by name" });
    fireEvent.change(search, { target: { value: "unknown" } });
    expect(picker.getByText("No exercises found.")).toBeTruthy();
    fireEvent.change(search, { target: { value: "  рАзГибАние ног  " } });
    const photo = picker.getByRole("button", { name: "Разгибание ног" }).querySelector("img")!;
    expect(photo.getAttribute("src")).toContain("leg-extension.webp");
    fireEvent.click(photo);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Remove machine: Разгибание ног" })).toBeTruthy();
    fireEvent.click(add);
    const reopened = within(screen.getByRole("dialog"));
    await reopened.findByText("Жим ногами сидя");
    expect(reopened.queryByText("Разгибание ног")).toBeNull();
    fireEvent.click(reopened.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(within(screen.getByLabelText("Exercises")).getAllByRole("button").at(-1)?.textContent).toContain("Разгибание ног");
    const ids = (s: any) => s.exercises.map((item: any) => item.exercise.id);
    expect(ids(await guestApi("/workouts/active"))).toEqual([...ids(active).slice(1), "leg-extension"]);
    expect(await guestApi("/settings/program")).toEqual(plan);
    await guestApi(`/workouts/${active.id}/finish`, { method: "POST" });
    expect(ids(await guestApi("/workouts/start", { method: "POST" }))).toEqual(ids(active));
  });

  it("persists machine notes when settings are reopened and in the next workout", async () => {
    render(<Workout done={vi.fn()} />);

    await screen.findByText(/0 \/ \d+ completed/);
    const grid = screen.getByLabelText("Exercises");
    fireEvent.click(within(grid).getAllByRole("button")[0]);
    fireEvent.click(screen.getByRole("button", { name: "Exercise settings" }));
    const notes = screen.getByLabelText("Machine notes");
    fireEvent.change(notes, { target: { value: "Seat 4, neutral grip" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));

    await waitFor(() =>
      expect(screen.queryByLabelText("Machine notes")).toBeNull(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Exercise settings" }));
    expect(
      (screen.getByLabelText("Machine notes") as HTMLTextAreaElement).value,
    ).toBe("Seat 4, neutral grip");

    const active: any = await guestApi("/workouts/active");
    await guestApi(`/workouts/${active.id}/finish`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    const next: any = await guestApi("/workouts/start", {
      method: "POST",
      body: JSON.stringify({ clientMutationId: crypto.randomUUID() }),
    });
    expect(next.exercises[0].notes).toBe("Seat 4, neutral grip");
  });

});


describe("authenticated workout finish", () => {
  const session = {
    id: "current",
    startedAt: "2026-10-07T21:50:00.000Z",
    status: "active",
    exercises: [{ id: "exercise", plannedSets: 1, sets: [{ id: "set", weight: 20, reps: 10, setNumber: 1, rir: null }] }],
  };
  const stale = { id: "stale", path: "/workouts/old/sets", init: { method: "POST", body: "old payload" } };
  const current = { id: "current-set", path: "/workouts/current/sets", init: { method: "POST", body: "current payload" } };
  const unsyncedMessage = "Some sets in this workout could not be synced. Your sets are saved on this device. Try finishing again.";

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("kirfit_token", "test-token");
    localStorage.setItem("kirfit_language", "en");
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-07T22:10:00.000Z")); // 00:10 in Berlin
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function confirmFinish() {
    await screen.findByText("1 / 1 completed");
    const primary = screen.getAllByRole("button", { name: "Finish workout" }).find((button) => button.closest(".workout-complete"))!;
    fireEvent.click(primary);
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Finish workout" }));
  }

  it.each([false, true])("waits for a direct set save before removal (initial failure=%s)", async (failFirst) => {
    const active: any = await guestApi("/workouts/start", { method: "POST", body: JSON.stringify({ clientMutationId: crypto.randomUUID() }) });
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    let posts = 0;
    let deleted = false;
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input);
      calls.push(`${init.method || "GET"} ${path}`);
      if (path === "/api/workouts/active") return Response.json(deleted ? { ...active, exercises: [] } : active);
      if (path.endsWith("/sets")) {
        posts++;
        if (posts === 1) return pending;
        return Response.json({});
      }
      if (init.method === "DELETE") {
        expect(posts).toBe(failFirst ? 2 : 1);
        expect(JSON.parse(localStorage.getItem("kirfit_pending") || "[]")).toEqual([]);
        deleted = true;
        return Response.json({ ...active, exercises: [] });
      }
      throw new Error(`Unexpected ${path}`);
    }));
    render(<Workout done={vi.fn()} />);
    const grid = await screen.findByLabelText("Exercises");
    fireEvent.click(within(grid).getAllByRole("button")[0]);
    fireEvent.change(screen.getAllByRole("spinbutton")[0], { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: /Complete set/ }));
    await waitFor(() => expect(posts).toBe(1));
    fireEvent.click(screen.getByLabelText("Machine menu"));
    fireEvent.click(screen.getByRole("button", { name: "Remove machine" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove machine" }));
    expect(deleted).toBe(false);
    // New direct saves cannot race a pending deletion.
    fireEvent.click(screen.getByRole("button", { name: /Complete set/ }));
    expect(posts).toBe(1);
    release(failFirst ? Response.json({ error: "lost response" }, { status: 503 }) : Response.json({}));
    await waitFor(() => expect(deleted).toBe(true));
    await screen.findByText("0 / 0 completed");
    expect(calls.at(-1)).toContain("DELETE");
  });

  it.each([false, true])("finishes after midnight with stale other-session writes (current pending=%s)", async (pending) => {
    queue(stale);
    if (pending) queue(current);
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      calls.push(path);
      if (path === "/api/workouts/active") return Response.json(session);
      if (path === "/api/workouts/current/sets") return Response.json({});
      if (path === "/api/workouts/current/finish") {
        expect(JSON.parse(localStorage.getItem("kirfit_pending")!)).toEqual([stale]);
        return Response.json({ ...session, status: "completed" });
      }
      return Response.json({ error: "session is not active" }, { status: 404 });
    }));
    const done = vi.fn();
    render(<Workout done={done} />);
    await confirmFinish();

    await waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(calls).toEqual([
      "/api/workouts/active",
      ...(pending ? ["/api/workouts/current/sets"] : []),
      "/api/workouts/current/finish",
    ]);
    expect(JSON.parse(localStorage.getItem("kirfit_pending")!)).toEqual([stale]);
    expect(screen.queryByText(unsyncedMessage)).toBeNull();
  });

  it("blocks finish on current-session sync failure, preserves writes, and allows retry", async () => {
    queue(stale);
    queue(current);
    let failSync = true;
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      calls.push(path);
      if (path === "/api/workouts/active") return Response.json(session);
      if (path.endsWith("/sets") && failSync) return Response.json({ error: "invalid set" }, { status: 400 });
      return Response.json({});
    }));
    const done = vi.fn();
    render(<Workout done={done} />);
    await confirmFinish();

    await screen.findByText(unsyncedMessage);
    expect(calls).toEqual(["/api/workouts/active", "/api/workouts/current/sets"]);
    expect(done).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem("kirfit_pending")!)).toEqual([stale, current]);
    expect(screen.queryByText(/Check the connection/)).toBeNull();

    failSync = false;
    await confirmFinish();
    await waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(calls.slice(-2)).toEqual(["/api/workouts/current/sets", "/api/workouts/current/finish"]);
    expect(JSON.parse(localStorage.getItem("kirfit_pending")!)).toEqual([stale]);
  });
});
