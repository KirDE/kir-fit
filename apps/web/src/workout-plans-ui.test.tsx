// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkoutPlans } from "./WorkoutPlans";
import { guestApi } from "./guest";

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const openPicker = () => {
  fireEvent.click(button("Add exercise"));
  return within(screen.getByRole("dialog", { name: "Add exercise" }));
};

describe("workout plan editor", () => {
  beforeEach(async () => {
    localStorage.clear();
    localStorage.setItem("kirfit_guest", "1");
    localStorage.setItem("kirfit_language", "en");
    // jsdom has no native modal dialog implementation.
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    render(<WorkoutPlans exercises={await guestApi("/exercises")} weekdays={[{ value: 0, name: "Sunday" }]} />);
    await screen.findByRole("button", { name: "Edit: Default" });
  });

  afterEach(cleanup);

  it("only offers deletion for saved plans and confirms before removing one from the schedule", async () => {
    fireEvent.click(button("Create workout"));
    expect(screen.queryByLabelText("Workout menu")).toBeNull();
    fireEvent.click(button("Cancel"));
    fireEvent.click(button("Edit: Default"));
    change("Workout name", "Unsaved name");
    const requestDelete = () => {
      fireEvent.click(screen.getByLabelText("Workout menu"));
      fireEvent.click(button("Delete workout"));
      return within(screen.getByRole("alertdialog", { name: /Default/ }));
    };
    const confirmation = requestDelete();
    expect(confirmation.getByText(/current workout, history and recorded sets/)).toBeTruthy();
    fireEvent.click(confirmation.getByRole("button", { name: "Cancel" }));
    expect(screen.getByDisplayValue("Unsaved name")).toBeTruthy();
    expect((await guestApi("/settings/program")).templates).toHaveLength(1);
    fireEvent.click(requestDelete().getByRole("button", { name: "Delete workout" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("button", { name: "Edit: Default" })).toBeNull();
    expect(screen.getByRole<HTMLSelectElement>("combobox").value).toBe("");
    expect(button("Create workout").disabled).toBe(false);
  });

  it("previews a localized guide and icon-only video without selecting the machine", () => {
    localStorage.setItem("kirfit_language", "ru");
    localStorage.setItem("kirfit_exercise_name_language", "en");
    fireEvent.click(button("Edit: Default"));
    fireEvent.click(button("Добавить упражнение"));
    const picker = within(screen.getByRole("dialog", { name: "Добавить упражнение" }));
    change("Серия тренажёров", "BodyCraft XPress");
    change("Поиск по названию", "calf raise");
    fireEvent.click(button("Информация об упражнении: Leg Press Calf Raise"));
    const preview = within(screen.getByRole("dialog", { name: "Leg Press Calf Raise" }));
    expect(preview.getByRole("img", { name: "Leg Press Calf Raise" }).getAttribute("src"))
      .toBe("/exercise-images/xpress-calf-raise.webp");
    expect(preview.getByText(/дополнительный модуль для жима ногами/)).toBeTruthy();
    expect(preview.getByText(/голеностопных суставах/)).toBeTruthy();
    const video = preview.getByRole("link", { name: "Смотреть на YouTube" });
    expect(video.getAttribute("href")).toBe("https://youtu.be/SpGFc3tVyLo");
    expect(video.textContent).toBe("");
    expect(video.querySelector("svg")).toBeTruthy();
    fireEvent.click(preview.getByRole("button", { name: "Закрыть" }));
    expect(picker.getByRole<HTMLInputElement>("searchbox").value).toBe("calf raise");
    expect(picker.getByRole<HTMLSelectElement>("combobox").value).toBe("BodyCraft XPress");
    fireEvent.click(picker.getByRole("button", { name: "Leg Press Calf Raise" }));
    expect(button("Настройки тренажёра: Leg Press Calf Raise")).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>("Шаг нагрузки").value).toBe("1");
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Единица нагрузки" }).value).toBe("units");
  });

  it("closes only the preview on Escape and omits unavailable guide content", () => {
    fireEvent.click(button("Edit: Default"));
    const picker = openPicker();
    change("Machine series", "BodyCraft XPress");
    change("Search by name", "hockey");
    fireEvent.click(button("Exercise info: Hockey Slap Shot"));
    const preview = screen.getByRole("dialog", { name: "Hockey Slap Shot" });
    expect(within(preview).queryByRole("link")).toBeNull();
    expect(preview.querySelector("p")).toBeNull();
    fireEvent(preview, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog", { name: "Hockey Slap Shot" })).toBeNull();
    expect(picker.getByRole("button", { name: "Hockey Slap Shot" })).toBeTruthy();
  });

  it("remembers BodyCraft and adds a movement independently of its Insignia namesake", () => {
    fireEvent.click(button("Edit: Default"));
    const picker = openPicker();
    fireEvent.change(picker.getByRole("combobox"), { target: { value: "BodyCraft XPress" } });
    change("Search by name", "shoulder press");
    fireEvent.click(picker.getByRole("button", { name: "Shoulder Press" }));
    const reopened = openPicker();
    expect(reopened.getByRole<HTMLSelectElement>("combobox").value).toBe("BodyCraft XPress");
    expect(reopened.queryByRole("button", { name: "Shoulder Press" })).toBeNull();
    expect(reopened.getByRole("button", { name: "Cable Shoulder Press" })).toBeTruthy();
  });

  it("mixes brands, remembers the series and replaces only the draft prescription", async () => {
    const active = await guestApi("/workouts/start", { method: "POST" });
    fireEvent.click(button("Edit: Default"));
    const picker = openPicker();
    const filter = picker.getByRole<HTMLSelectElement>("combobox", { name: "Machine series" });
    expect(filter.value).toBe("Life Fitness Insignia");
    fireEvent.change(filter, { target: { value: "all" } });
    change("Search by name", "leg extension");
    expect(picker.getByRole("button", { name: "Leg Extension · Life Fitness Insignia" })).toBeTruthy();
    fireEvent.click(picker.getByRole("button", { name: "Leg Extension · Technogym Selection 900" }));
    const reopened = openPicker();
    expect(reopened.getByRole<HTMLSelectElement>("combobox").value).toBe("all");
    expect(reopened.queryByRole("button", { name: "Leg Extension · Technogym Selection 900" })).toBeNull();
    fireEvent.change(reopened.getByRole("combobox"), { target: { value: "Life Fitness Insignia" } });
    fireEvent.click(reopened.getByRole("button", { name: "Close" }));
    fireEvent.click(button("Exercise settings: Chest Press"));
    change("Sets", "5");
    change("Minimum", "6");
    change("Maximum", "9");
    change("Rest time (sec)", "135");
    change("Weight step", "1");
    change("Load unit", "units");
    fireEvent.click(button("Replace machine"));
    const swap = within(screen.getByRole("dialog", { name: "Replace machine" }));
    expect(swap.queryByText("Leg Press")).toBeNull();
    fireEvent.click(swap.getByRole("button", { name: "Chest Press · Technogym Selection 900" }));
    expect(button("Exercise settings: Chest Press").textContent).toContain("Technogym Selection 900");
    expect(screen.getByLabelText<HTMLInputElement>("Weight step").value).toBe("2.5");
    expect(screen.getByLabelText<HTMLSelectElement>("Load unit").value).toBe("kg");
    fireEvent.click(button("Save workout"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const saved = (await guestApi("/settings/program")).templates[0].exercises;
    expect(saved).toHaveLength(9);
    expect(saved[0].exerciseId).toBe("leg-press");
    expect(saved[1]).toMatchObject({
      exerciseId: "tg900-chest-press", sets: 5, minReps: 6, maxReps: 9,
      restSeconds: 135, increment: 2.5, measurementUnit: "kg",
    });
    expect(saved.at(-1).exerciseId).toBe("tg900-leg-extension");
    expect(await guestApi("/workouts/active")).toEqual(active);
  });

  it("keeps settings with the selected photo across moves and saves only the future plan", async () => {
    const active = await guestApi("/workouts/start", { method: "POST" });
    const before = await guestApi("/settings/program");
    fireEvent.click(button("Edit: Default"));
    expect(screen.queryByRole("spinbutton")).toBeNull();
    const chest = button("Exercise settings: Chest Press");
    const photo = chest.querySelector("img")!;
    expect(photo.getAttribute("src")).toContain("chest-press.webp");
    fireEvent.click(photo);
    expect(chest.getAttribute("aria-expanded")).toBe("true");
    const grid = screen.getByLabelText("Exercises");
    const settings = screen.getByRole("group", { name: "2. Chest Press" });
    expect(grid.children[2]).toBe(settings);
    const reps = within(settings).getByRole("group", { name: "Reps" });
    expect(within(settings).getAllByRole("spinbutton")).toEqual([
      screen.getByLabelText("Sets"), screen.getByLabelText("Rest time (sec)"),
      within(reps).getByLabelText("Minimum"), within(reps).getByLabelText("Maximum"),
      screen.getByLabelText("Weight step"),
    ]);
    change("Sets", "4");
    change("Minimum", "6");
    change("Maximum", "9");
    change("Rest time (sec)", "135");
    change("Weight step", "1.25");
    change("Load unit", "units");
    fireEvent.click(button("Move down: Chest Press"));
    expect(grid.children[4]).toBe(screen.getByRole("group", { name: "3. Chest Press" }));
    fireEvent.click(button("Remove machine: Seated Leg Press"));
    expect(screen.getByRole("group", { name: "2. Chest Press" })).toBeTruthy();
    fireEvent.click(button("Exercise settings: Lat Pulldown"));
    expect(chest.getAttribute("aria-expanded")).toBe("false");
    expect(button("Move up: Lat Pulldown").disabled).toBe(true);
    fireEvent.click(photo);
    expect(screen.getByDisplayValue("135")).toBeTruthy();
    fireEvent.click(photo);
    expect(screen.queryByRole("spinbutton")).toBeNull();
    expect(await guestApi("/settings/program")).toEqual(before);
    fireEvent.click(button("Save workout"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const saved = await guestApi("/settings/program");
    expect(saved.assignments).toEqual(before.assignments);
    expect(saved.templates[0].exercises).toHaveLength(7);
    expect(saved.templates[0].exercises[0].exerciseId).toBe("lat-pulldown");
    expect(saved.templates[0].exercises[1]).toMatchObject({
      exerciseId: "chest-press", sets: 4, minReps: 6, maxReps: 9, restSeconds: 135, increment: 1.25, measurementUnit: "units",
    });
    expect(await guestApi("/workouts/active")).toEqual(active);
  });

  it("searches localized photos, excludes selected exercises and discards a cancelled draft", async () => {
    localStorage.setItem("kirfit_exercise_name_language", "ru");
    const before = await guestApi("/settings/program");
    fireEvent.click(button("Edit: Default"));
    change("Workout name", "Temporary");
    fireEvent.click(button("Remove machine: Жим от груди"));
    expect(screen.queryByRole("group")).toBeNull();
    const picker = openPicker();
    expect(picker.queryByText("Жим ногами сидя")).toBeNull();
    expect(picker.getByText("Жим от груди")).toBeTruthy();
    fireEvent.change(picker.getByRole("searchbox"), { target: { value: "  рАзГибАние ног " } });
    expect(picker.queryByText("Жим от груди")).toBeNull();
    fireEvent.click(picker.getByRole("button", { name: "Разгибание ног" }).querySelector("img")!);
    expect(button("Move down: Разгибание ног").disabled).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>("Maximum").value).toBe("15");
    change("Sets", "7");
    const reopened = openPicker();
    expect(reopened.queryByText("Разгибание ног")).toBeNull();
    fireEvent(screen.getByRole("dialog", { name: "Add exercise" }), new Event("cancel", { cancelable: true }));
    expect(screen.getByDisplayValue("Temporary")).toBeTruthy();
    fireEvent.click(button("Cancel"));
    expect(await guestApi("/settings/program")).toEqual(before);
    expect(await guestApi("/workouts/active")).toBeNull();
    fireEvent.click(button("Edit: Default"));
    expect(button("Exercise settings: Жим от груди")).toBeTruthy();
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("blocks invalid collapsed settings and retains a new draft after a failed save", async () => {
    fireEvent.click(button("Create workout"));
    change("Workout name", "Default");
    const save = button("Save workout");
    expect(save.disabled).toBe(true);
    fireEvent.click(openPicker().getByRole("button", { name: "Leg Extension" }));
    change("Minimum", "16");
    expect(save.disabled).toBe(true);
    change("Minimum", "8");
    change("Rest time (sec)", "29");
    fireEvent.click(button("Close"));
    expect(save.disabled).toBe(true);
    expect(screen.getByText("Check exercise settings")).toBeTruthy();
    fireEvent.click(button("Exercise settings: Leg Extension"));
    change("Rest time (sec)", "90");
    fireEvent.click(save);
    await screen.findByRole("alert");
    change("Workout name", "Legs");
    fireEvent.click(save);
    await screen.findByRole("button", { name: "Edit: Legs" });
    const program = await guestApi("/settings/program");
    expect(program.templates[1].exercises).toMatchObject([{
      exerciseId: "leg-extension", sets: 2, minReps: 8, maxReps: 15, restSeconds: 90, increment: 2.5, measurementUnit: "kg",
    }]);
  });
});
