// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Nutrition, NutritionDashboardCard } from "./Nutrition";
import { localDate, moveLocalDate } from "./nutrition";

describe("nutrition mobile workflow", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("kirfit_guest", "1");
    localStorage.setItem("kirfit_language", "en");
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: true,
    });
  });

  it("keeps totals empty until manual review is explicitly saved", async () => {
    render(<Nutrition />);
    await screen.findByText("No food recorded for this day.");
    fireEvent.click(screen.getByRole("button", { name: /add food/i }));
    fireEvent.click(screen.getByRole("button", { name: /enter manually/i }));
    expect(screen.queryByRole("combobox")).toBeNull();

    fireEvent.change(screen.getByLabelText("Meal name"), {
      target: { value: "Protein bowl" },
    });
    fireEvent.change(screen.getByLabelText("Food"), {
      target: { value: "Chicken and rice" },
    });
    const item = screen.getByLabelText("Food").closest("fieldset")!;
    const numeric = within(item).getAllByRole("spinbutton");
    fireEvent.change(numeric[0], { target: { value: "400" } });
    fireEvent.change(numeric[1], { target: { value: "600" } });
    fireEvent.change(numeric[2], { target: { value: "60" } });
    fireEvent.change(numeric[3], { target: { value: "15" } });
    fireEvent.change(numeric[4], { target: { value: "55" } });
    fireEvent.change(numeric[5], { target: { value: "6" } });
    fireEvent.click(screen.getByRole("button", { name: "50%" }));

    expect(localStorage.getItem("kirfit_guest_nutrition_v1")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /save to journal/i }));
    await screen.findByText("Protein bowl");
    expect(screen.getByText("30 g")).toBeTruthy();
    expect(screen.getByText("300 kcal")).toBeTruthy();
  });

  it("closes the editor immediately and queues text recognition in the background", async () => {
    let resolveQueued!: (response: Response) => void;
    const queuedResponse = new Promise<Response>((resolve) => { resolveQueued = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/nutrition/photos/analyze-text") && init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({
          description: "Chicken curry with rice",
          occurredOn: localDate(),
        });
        expect(new Headers(init.headers).get("Idempotency-Key")).toBeTruthy();
        return queuedResponse;
      }
      if (url.endsWith("/api/nutrition/photos"))
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      return new Response("{}", { status: 404 });
    }));

    render(<Nutrition />);
    await screen.findByText("No food recorded for this day.");
    fireEvent.click(screen.getByRole("button", { name: /add food/i }));
    fireEvent.click(screen.getByRole("button", { name: /enter manually/i }));
    const title = screen.getByLabelText("Meal name");
    expect((screen.getByRole("button", { name: /estimate from description/i }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(title, { target: { value: "Chicken curry with rice" } });
    fireEvent.click(screen.getByRole("button", { name: /estimate from description/i }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("Chicken curry with rice")).toBeTruthy();
    expect(screen.getByText("Analysis in progress")).toBeTruthy();

    resolveQueued(Response.json({
      analysisId: "text-analysis-1",
      status: "processing",
      sourceKind: "text",
      description: "Chicken curry with rice",
      occurredOn: localDate(),
      createdAt: new Date().toISOString(),
      thumbnailUrl: null,
    }, { status: 202 }));
    await waitFor(() => expect(screen.getByText("Chicken curry with rice")).toBeTruthy());
  });

  it("shows a failed text recognition in red and lets it be queued again", async () => {
    const failedJob = {
      analysisId: "text-analysis-failed",
      status: "manual_required",
      sourceKind: "text",
      description: "150 g fish and an egg",
      occurredOn: localDate(),
      createdAt: new Date().toISOString(),
      failureCode: "timeout",
      message: "Text analysis timed out",
      retryable: true,
      thumbnailUrl: null,
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/nutrition/photos/analyze/text-analysis-failed/retry") && init?.method === "POST")
        return Response.json({ ...failedJob, status: "processing", failureCode: undefined }, { status: 202 });
      if (url.endsWith("/api/nutrition/photos"))
        return Response.json([failedJob]);
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<Nutrition />);
    await screen.findByText("150 g fish and an egg");
    expect(container.querySelector(".nutrition-analysis-card.manual_required")).toBeTruthy();
    expect(container.querySelector(".nutrition-failed-indicator")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /150 g fish and an egg/i }));
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/nutrition/photos/analyze/text-analysis-failed/retry",
      expect.objectContaining({ method: "POST" }),
    ));
    expect(screen.getByText("Analysis in progress")).toBeTruthy();
  });

  it("keeps polling through transient failures and imports the completed guest meal once", async () => {
    const pending = {
      analysisId: "poll-recovery",
      status: "processing",
      createdAt: new Date().toISOString(),
      description: "Pending soup",
    };
    const completed = {
      ...pending,
      status: "completed",
      result: {
        summary: "Lentil soup",
        foods: [{ name: "Soup", estimatedGrams: 250, calories: 180, proteinGrams: 12 }],
      },
    };
    const photos = vi.fn()
      .mockResolvedValueOnce(Response.json([pending]))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockRejectedValueOnce(new TypeError("Network unavailable"))
      .mockResolvedValueOnce(Response.json([completed]));
    vi.stubGlobal("fetch", photos);
    vi.useFakeTimers();
    const poll = async () => {
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    };
    await act(async () => { render(<Nutrition />); });
    await vi.waitFor(() => expect(screen.getByText("Pending soup")).toBeTruthy());
    for (const count of [2, 3]) {
      await poll();
      expect(photos).toHaveBeenCalledTimes(count);
      expect(screen.getByText("Pending soup")).toBeTruthy();
      expect(screen.getByText("Analysis in progress")).toBeTruthy();
    }
    await poll();
    await vi.waitFor(() => expect(screen.getByText("Lentil soup")).toBeTruthy());
    expect(screen.getByText("12 / — g")).toBeTruthy();
    expect(screen.queryByText("Pending soup")).toBeNull();
    const saved = JSON.parse(localStorage.getItem("kirfit_guest_nutrition_v1") || "{}");
    expect(saved.entries).toMatchObject([{ sourceAnalysisId: pending.analysisId, calories: 180 }]);
    await poll();
    expect(photos).toHaveBeenCalledTimes(4);
  });

  it("resumes account polling after day requests fail while the photo list succeeds", async () => {
    localStorage.removeItem("kirfit_guest");
    localStorage.setItem("kirfit_token", "test-token");
    vi.useFakeTimers();
    const date = localDate();
    const createdAt = new Date().toISOString();
    const pending = {
      analysisId: "day-recovery", status: "processing", occurredOn: date, createdAt,
      description: "Pending lunch",
    };
    const totals = { calories: 300, proteinGrams: 20, fatGrams: 8, carbsGrams: 37, fiberGrams: 4 };
    const item = { name: "Chili", amountGrams: 250, ...totals };
    const entry = {
      id: "saved-lunch", occurredAt: createdAt, mealType: "lunch", title: "Chili",
      consumedPercent: 100, items: [item], ...totals,
    };
    const completed = {
      ...pending, status: "completed", entryId: entry.id,
      result: { summary: entry.title, foods: [item] },
    };
    let photoRequests = 0;
    let dayRequests = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/nutrition/photos")) {
        photoRequests++;
        return Response.json([photoRequests < 3 ? pending : completed]);
      }
      if (url.includes(`/api/nutrition/days/${date}`)) {
        dayRequests++;
        if (dayRequests === 1)
          return Response.json({ date, entries: [], totals: { calories: 0, proteinGrams: 0 } });
        if (dayRequests <= 3) return Response.json({ error: "Unavailable" }, { status: 503 });
        return Response.json({ date, entries: [entry], totals });
      }
      return new Response(null, { status: 404 });
    }));

    const poll = async () => {
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    };
    await act(async () => { render(<Nutrition />); });
    expect(screen.getByText("Pending lunch")).toBeTruthy();
    for (const attempt of [2, 3]) {
      await poll();
      expect(photoRequests).toBe(attempt);
      expect(dayRequests).toBe(attempt);
      expect(screen.getByText("Could not load nutrition data.")).toBeTruthy();
    }
    await poll();
    expect(screen.queryByText("Could not load nutrition data.")).toBeNull();
    expect(screen.getAllByText("Chili")).toHaveLength(1);
    expect(screen.getByText("20 / — g")).toBeTruthy();
    await poll();
    expect(photoRequests).toBe(4);
    expect(dayRequests).toBe(4);
  });

  it("includes today's completed photo estimates on the home dashboard", async () => {
    localStorage.setItem(
      "kirfit_guest_nutrition_v1",
      JSON.stringify({
        profile: {
          heightCm: 180,
          goalWeightKg: null,
          proteinTargetMode: "manual",
          manualProteinTargetGrams: 100,
        },
        entries: [],
      }),
    );
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/api/nutrition/photos")) {
        return new Response(JSON.stringify([{
          analysisId: "analysis-dashboard-1",
          status: "completed",
          createdAt: new Date().toISOString(),
          result: {
            summary: "Protein meal",
            foods: [{
              name: "Chicken",
              portion: { estimatedGrams: 200 },
              calories: { estimate: 420 },
              proteinGrams: { estimate: 35 },
              fatGrams: { estimate: 14 },
              carbsGrams: { estimate: 30 },
              fiberGrams: { estimate: 4 },
            }],
            assumptions: [],
            clarificationQuestions: [],
          },
        }]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    }));

    const { container } = render(<NutritionDashboardCard open={() => undefined} />);

    const dashboard = await within(container).findByRole("button", { name: /protein/i });
    expect(dashboard.textContent).toMatch(/35 \/ 100 g/);
    expect(dashboard.textContent).toMatch(/35% · 420 kcal/);
  });

  it("shows uncapped protein percent and updates after deleting an entry", async () => {
    localStorage.setItem(
      "kirfit_guest_nutrition_v1",
      JSON.stringify({
        profile: {
          heightCm: 180,
          goalWeightKg: null,
          proteinTargetMode: "manual",
          manualProteinTargetGrams: 100,
        },
        entries: [
          {
            id: "meal-1",
            occurredAt: `${localDate()}T12:00:00`,
            mealType: "lunch",
            title: "Protein day",
            consumedPercent: 100,
            calories: 1000,
            proteinGrams: 125,
            fatGrams: 20,
            carbsGrams: 50,
            fiberGrams: 8,
            items: [
              {
                id: "food-1",
                name: "Protein foods",
                estimatedGrams: 700,
                calories: 1000,
                proteinGrams: 125,
                fatGrams: 20,
                carbsGrams: 50,
                fiberGrams: 8,
              },
            ],
          },
        ],
      }),
    );
    render(<Nutrition />);
    await screen.findByText("125%");
    expect(screen.getByText("Target exceeded")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /protein day/i }));
    fireEvent.click(screen.getByRole("button", { name: /^delete$/i }));
    await screen.findByRole("alertdialog");
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /^delete$/i }));
    await waitFor(() => expect(screen.queryByText("Protein day")).toBeNull());
    expect(await screen.findByText("No food recorded for this day.")).toBeTruthy();
  });

  it("treats a photo estimate as ready and lets only its weight be edited", async () => {
    let photoDeleted = false;
    const analysis = {
      summary: "Breaded fish and vegetables",
      foods: [{
        name: "Breaded fish",
        portion: { estimatedGrams: 180 },
        calories: { estimate: 360 },
        proteinGrams: { estimate: 30 },
        fatGrams: { estimate: 18 },
        carbsGrams: { estimate: 22 },
        fiberGrams: { estimate: 1 },
      }],
      assumptions: [],
      clarificationQuestions: [],
    };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/nutrition/photos/analysis-async-1") && init?.method === "DELETE") {
        photoDeleted = true;
        return new Response(null, { status: 204 });
      }
      if (url.endsWith("/api/nutrition/photos")) {
        return new Response(JSON.stringify(photoDeleted ? [] : [{
          analysisId: "analysis-async-1",
          status: "manual_required",
          createdAt: new Date().toISOString(),
          result: analysis,
          failureCode: "malformed_response",
          message: "The updated estimate was incomplete",
          thumbnailUrl: null,
          metadata: { clarificationRound: 0 },
        }]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    }));

    const { container } = render(<Nutrition />);
    const open = await screen.findByRole("button", {
      name: /breaded fish and vegetables.*ready/i,
    });
    await waitFor(() => expect(
      JSON.parse(localStorage.getItem("kirfit_guest_nutrition_v1") || "{}").entries?.[0]?.title,
    ).toBe("Breaded fish and vegetables"));
    expect(screen.getAllByText("Breaded fish and vegetables")).toHaveLength(1);
    expect(container.querySelector(".nutrition-protein")?.textContent).toMatch(/30 \/ — g/);
    expect(container.querySelector(".nutrition-macros")?.textContent).toMatch(/360kcal/);
    expect(open.textContent).toMatch(/360 kcal.*30 g protein/i);
    fireEvent.click(open);
    const details = await screen.findByRole("dialog");
    expect(within(details).getByRole("heading", { name: /meal details/i })).toBeTruthy();
    expect(within(details).getByText(/recognized from the photo/i)).toBeTruthy();
    expect(screen.queryByText(/photo analysis is unavailable/i)).toBeNull();
    expect(within(details).queryByText(/optional questions/i)).toBeNull();
    expect(within(details).getByRole("button", { name: "Correct with AI" })).toBeTruthy();
    expect(within(details).queryByLabelText("Meal name")).toBeNull();
    expect(within(details).queryByLabelText("Food")).toBeNull();
    const weight = within(details).getByRole("spinbutton") as HTMLInputElement;
    expect(within(details).getAllByRole("spinbutton")).toHaveLength(1);
    fireEvent.focus(weight);
    fireEvent.change(weight, { target: { value: "" } });
    expect(weight.value).toBe("");
    fireEvent.change(weight, { target: { value: "360" } });
    expect(weight.value).toBe("360");
    expect(within(details).getByText("720")).toBeTruthy();
    fireEvent.click(within(details).getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(photoDeleted).toBe(true));
    const saved = JSON.parse(localStorage.getItem("kirfit_guest_nutrition_v1") || "{}");
    expect(saved.entries).toHaveLength(1);
    expect(saved.entries[0]).toMatchObject({
      manuallyEdited: true,
      title: "Breaded fish and vegetables",
      calories: 720,
      proteinGrams: 60,
      items: [{ estimatedGrams: 360 }],
    });
  });

  it("closes the chooser immediately and shows an uploading photo card", async () => {
    let finishUpload!: (response: Response) => void;
    const uploadResponse = new Promise<Response>((resolve) => { finishUpload = resolve; });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/nutrition/photos/analyze") && init?.method === "POST") {
        expect((init.body as FormData).get("occurredOn")).toBe(
          moveLocalDate(localDate(), -1),
        );
        return uploadResponse;
      }
      if (url.endsWith("/api/nutrition/photos"))
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      return new Response("{}", { status: 404 });
    }));
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:meal-preview"),
      revokeObjectURL: vi.fn(),
    });

    const { container } = render(<Nutrition />);
    await screen.findByText("No food recorded for this day.");
    fireEvent.click(within(container).getByRole("button", { name: "Previous day" }));
    await within(container).findByText("No food recorded for this day.");
    fireEvent.click(within(container).getByRole("button", { name: /add food/i }));
    const input = container.querySelector('input[type="file"][capture="environment"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(["photo"], "meal.jpg", { type: "image/jpeg" })] },
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const pending = await screen.findByText("Estimating food and portions…");
    expect(pending.closest(".nutrition-analysis-card")?.getAttribute("aria-busy")).toBe("true");
    expect(container.querySelector('img[src="blob:meal-preview"]')).toBeTruthy();

    finishUpload(new Response(JSON.stringify({
      analysisId: "analysis-upload-1",
      status: "processing",
      createdAt: new Date().toISOString(),
    }), { status: 202, headers: { "Content-Type": "application/json" } }));
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:meal-preview"));
  });

  it("keeps questions optional and marks them with a small card indicator", async () => {
    let clarificationQueued = false;
    let clarificationAnswers: Record<string, string> = {};
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/clarify") && init?.method === "POST") {
        clarificationQueued = true;
        clarificationAnswers = JSON.parse(String(init.body)).answers;
        return new Response(JSON.stringify({
          analysisId: "analysis-final-review",
          status: "processing",
        }), { status: 202, headers: { "Content-Type": "application/json" } });
      }
      if (url.endsWith("/api/nutrition/photos")) {
        return new Response(JSON.stringify([{
          analysisId: "analysis-final-review",
          sourceKind: "text",
          status: "completed",
          createdAt: new Date().toISOString(),
          result: {
            summary: "Final fish estimate",
            foods: [{
              name: "Fish",
              portion: { estimatedGrams: 180 },
              calories: { estimate: 360 },
              proteinGrams: { estimate: 30 },
              fatGrams: { estimate: 18 },
              carbsGrams: { estimate: 22 },
              fiberGrams: { estimate: 1 },
            }],
            assumptions: [],
            clarificationQuestions: [{
              id: "extra",
              question: "**Required:** Another detail?",
              options: ["Yes", "No"],
            }],
          },
          metadata: { clarificationRound: 0 },
          thumbnailUrl: null,
        }]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    }));

    render(<Nutrition />);
    const open = await screen.findByRole("button", {
      name: /final fish estimate.*ready.*optional questions/i,
    });
    expect(open.querySelector(".lucide-utensils")).toBeTruthy();
    expect(within(open).getByLabelText("Optional questions")).toBeTruthy();
    expect(screen.getByText("30 / — g")).toBeTruthy();
    fireEvent.click(open);
    const details = await screen.findByRole("dialog");
    expect(within(details).getByRole("heading", { name: /meal details/i })).toBeTruthy();
    expect(within(details).queryByRole("combobox")).toBeNull();
    expect(within(details).getByText("Another detail?")).toBeTruthy();
    expect(screen.queryByText(/review estimate/i)).toBeNull();
    fireEvent.click(within(details).getByText("Optional questions"));
    expect(within(details).queryByText(/required/i)).toBeNull();
    fireEvent.click(within(details).getByLabelText("Yes"));
    fireEvent.change(within(details).getByLabelText("Comment"), {
      target: { value: "   " },
    });
    fireEvent.click(within(details).getByRole("button", { name: /update estimate/i }));
    await waitFor(() => expect(clarificationQueued).toBe(true));
    expect(clarificationAnswers).toEqual({
      extra: "Yes",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("allows another free-text AI correction after questions were already answered", async () => {
    let correctionAnswers: Record<string, string> = {};
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/clarify") && init?.method === "POST") {
        correctionAnswers = JSON.parse(String(init.body)).answers;
        return new Response(JSON.stringify({ analysisId: "analysis-correct-again", status: "processing" }), {
          status: 202,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/nutrition/photos")) {
        return new Response(JSON.stringify([{
          analysisId: "analysis-correct-again",
          sourceKind: "text",
          status: "completed",
          createdAt: new Date().toISOString(),
          result: {
            summary: "Fish and egg",
            foods: [{
              name: "Fish and egg",
              portion: { estimatedGrams: 200 },
              calories: { estimate: 265 },
              proteinGrams: { estimate: 41 },
              fatGrams: { estimate: 11 },
              carbsGrams: { estimate: 1 },
              fiberGrams: { estimate: 0 },
            }],
            assumptions: [],
            clarificationQuestions: [],
          },
          metadata: { clarificationRound: 1 },
          thumbnailUrl: null,
        }]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    }));

    render(<Nutrition />);
    fireEvent.click(await screen.findByRole("button", { name: /fish and egg.*ready/i }));
    const details = await screen.findByRole("dialog");
    expect(within(details).queryByText("Optional questions")).toBeNull();
    const correction = within(details).getByPlaceholderText("Describe what should be corrected or added");
    fireEvent.change(correction, { target: { value: "It was 150 g of white fish and one egg" } });
    fireEvent.click(within(details).getByRole("button", { name: "Correct with AI" }));
    await waitFor(() => expect(correctionAnswers).toEqual({
      additional_context: "It was 150 g of white fish and one egg",
    }));
  });

  it("saves a backdated guest estimate once, updates it and copies the thumbnail before cleanup", async () => {
    const yesterday = moveLocalDate(localDate(), -1);
    const entries = () => JSON.parse(localStorage.getItem("kirfit_guest_nutrition_v1") || "{}").entries;
    let round = 0;
    let thumbnailDeleted = false;
    let thumbnailAvailable = false;
    let thumbnailAtDelete: string | null = null;
    const job = () => ({
      analysisId: "guest-yesterday",
      occurredOn: yesterday,
      createdAt: new Date().toISOString(),
      status: "completed",
      thumbnailUrl: thumbnailDeleted ? null : "/api/nutrition/photos/guest-yesterday/thumbnail",
      metadata: { clarificationRound: round },
      result: {
        summary: "Guest salad",
        foods: [{ name: "Salad", estimatedGrams: 200, calories: [300, 240, 200][round], proteinGrams: 20 }],
        clarificationQuestions: round ? [] : [{ id: "oil", question: "Oil?", options: ["Yes", "No"] }],
      },
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/photos")) return Response.json([job()]);
      if (url.endsWith("/clarify")) {
        round += 1;
        return Response.json(job(), { status: 202 });
      }
      if (url.endsWith("/thumbnail") && init?.method === "DELETE") {
        thumbnailAtDelete = entries()[0].thumbnailUrl;
        thumbnailDeleted = true;
        return new Response(null, { status: 204 });
      }
      if (url.endsWith("/thumbnail") && thumbnailAvailable)
        return new Response(new Uint8Array([255, 216, 255]), { headers: { "Content-Type": "image/jpeg" } });
      return new Response(null, { status: 503 });
    }));
    render(<Nutrition />);
    await screen.findByText("No food recorded for this day.");
    const id = entries()[0].id;
    expect(entries()).toHaveLength(1);
    expect(screen.getByText("0 / — g")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Previous day" }));
    fireEvent.click(await screen.findByRole("button", { name: /guest salad.*optional questions/i }));
    expect(screen.getByText("20 / — g")).toBeTruthy();
    fireEvent.click(screen.getByText("Optional questions"));
    fireEvent.click(screen.getByLabelText("No"));
    fireEvent.click(screen.getByRole("button", { name: /update estimate/i }));
    await waitFor(() => expect(entries()).toMatchObject([{ id, calories: 240 }]));
    expect(thumbnailDeleted).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /guest salad.*ready/i }));
    expect(screen.queryByText("Optional questions")).toBeNull();
    expect(screen.getByRole("button", { name: "Correct with AI" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    thumbnailAvailable = true;
    fireEvent.click(screen.getByRole("button", { name: /back to today/i }));
    await screen.findByText("No food recorded for this day.");
    await waitFor(() => expect(thumbnailDeleted).toBe(true));
    expect(thumbnailAtDelete).toBe("data:image/jpeg;base64,/9j/");
    fireEvent.click(screen.getByRole("button", { name: "Previous day" }));
    await screen.findByText("Guest salad");
    expect(entries()).toMatchObject([{ id, thumbnailUrl: thumbnailAtDelete, calories: 240 }]);
    expect(screen.getByText("20 / — g")).toBeTruthy();
    expect(document.querySelector("img")?.src).toBe(thumbnailAtDelete);
    fireEvent.click(screen.getByRole("button", { name: /guest salad.*ready/i }));
    fireEvent.change(screen.getByPlaceholderText("Describe what should be corrected or added"), {
      target: { value: "Only half a portion" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Correct with AI" }));
    await waitFor(() => expect(entries()).toMatchObject([{ id, thumbnailUrl: thumbnailAtDelete, calories: 200 }]));
    expect(screen.queryByLabelText("Optional questions")).toBeNull();
  });

  it("uses the linked account entry for totals and manual edits", async () => {
    localStorage.removeItem("kirfit_guest");
    localStorage.setItem("kirfit_token", "test-token");
    const occurredAt = new Date().toISOString();
    const item = { name: "Rice", amountGrams: 100, calories: 120, proteinGrams: 3, fatGrams: 0, carbsGrams: 25, fiberGrams: 1 };
    const entry = { id: "saved", occurredAt, mealType: "lunch", title: "Rice", consumedPercent: 100,
      items: [item], ...item, photo: { analysisId: "rice" } };
    let patch: any;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/photos")) return Response.json(patch ? [] : [{
        analysisId: "rice", entryId: entry.id, createdAt: occurredAt, status: "completed",
        result: { summary: "Rice", foods: [item], clarificationQuestions: [{ id: "oil", question: "Oil?" }] },
      }]);
      if (url.includes("/days/")) {
        const updated = patch ? { ...entry, ...patch, ...patch.items[0] } : entry;
        return Response.json({ date: localDate(), entries: [updated], totals: updated });
      }
      if (url.endsWith("/entries/saved") && init?.method === "PATCH") {
        patch = JSON.parse(String(init.body));
        return Response.json(entry);
      }
      return new Response(null, { status: 404 });
    }));
    render(<Nutrition />);
    const open = await screen.findByRole("button", { name: /rice.*optional questions/i });
    expect(screen.getAllByText("Rice")).toHaveLength(1);
    expect(screen.getByText("3 / — g")).toBeTruthy();
    fireEvent.click(open);
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "200" } });
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await screen.findByText("6 / — g");
    expect(patch).toMatchObject({ occurredAt, mealType: "lunch", items: [{ calories: 240 }] });
    expect(patch).not.toHaveProperty("analysisId");
    expect(screen.queryByLabelText("Optional questions")).toBeNull();
  });

  it("labels the selected day and keeps meals separated while navigating", async () => {
    const today = localDate();
    const yesterday = moveLocalDate(today, -1);
    localStorage.setItem(
      "kirfit_guest_nutrition_v1",
      JSON.stringify({
        profile: {
          heightCm: 180,
          goalWeightKg: null,
          proteinTargetMode: "manual",
          manualProteinTargetGrams: 100,
        },
        entries: [
          {
            id: "today-meal",
            occurredAt: `${today}T12:00:00`,
            mealType: "lunch",
            title: "Today meal",
            consumedPercent: 100,
            calories: 300,
            proteinGrams: 30,
            fatGrams: 10,
            carbsGrams: 20,
            fiberGrams: 3,
            items: [],
          },
          {
            id: "yesterday-meal",
            occurredAt: `${yesterday}T12:00:00`,
            mealType: "lunch",
            title: "Yesterday meal",
            consumedPercent: 100,
            calories: 200,
            proteinGrams: 20,
            fatGrams: 8,
            carbsGrams: 15,
            fiberGrams: 2,
            items: [],
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } }),
    ));

    const { container } = render(<Nutrition />);
    await within(container).findByText("Today meal");
    expect(within(container).getByText("Today")).toBeTruthy();

    fireEvent.click(within(container).getByRole("button", { name: "Previous day" }));
    await within(container).findByText("Yesterday meal");
    expect(within(container).queryByText("Today meal")).toBeNull();
    expect(within(container).getByText("Yesterday")).toBeTruthy();
    expect(within(container).getByText("20 / 100 g")).toBeTruthy();

    fireEvent.click(within(container).getByRole("button", { name: /yesterday.*back to today/i }));
    await within(container).findByText("Today meal");
    expect(within(container).queryByText("Yesterday meal")).toBeNull();
    expect(within(container).getByText("30 / 100 g")).toBeTruthy();
  });

  it("ignores a late response from a previously selected day", async () => {
    localStorage.removeItem("kirfit_guest");
    localStorage.setItem("kirfit_token", "test-token");
    const today = localDate();
    const yesterday = moveLocalDate(today, -1);
    let requestedToday = false;
    let resolveToday!: (response: Response) => void;
    const delayedToday = new Promise<Response>((resolve) => { resolveToday = resolve; });
    const day = (date: string, title: string) => ({
      date,
      proteinTarget: 100,
      totals: { calories: 250, proteinGrams: 25, fatGrams: 8, carbsGrams: 20, fiberGrams: 2 },
      entries: [{
        id: `${date}-meal`,
        occurredAt: `${date}T12:00:00Z`,
        mealType: "lunch",
        title,
        consumedPercent: 100,
        calories: 250,
        proteinGrams: 25,
        fatGrams: 8,
        carbsGrams: 20,
        fiberGrams: 2,
        items: [],
      }],
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/api/nutrition/days/${today}`)) {
        requestedToday = true;
        return delayedToday;
      }
      if (url.includes(`/api/nutrition/days/${yesterday}`)) {
        return new Response(JSON.stringify(day(yesterday, "Selected yesterday")), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/nutrition/photos")) {
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    }));

    const { container } = render(<Nutrition />);
    await waitFor(() => expect(requestedToday).toBe(true));
    fireEvent.click(within(container).getByRole("button", { name: "Previous day" }));
    await within(container).findByText("Selected yesterday");

    await act(async () => {
      resolveToday(new Response(JSON.stringify(day(today, "Late today")), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }));
      await delayedToday;
    });
    expect(within(container).getByText("Selected yesterday")).toBeTruthy();
    expect(within(container).queryByText("Late today")).toBeNull();
    expect(within(container).getByText("Yesterday")).toBeTruthy();
  });

  it("rounds combined journal and photo nutrients for display", async () => {
    localStorage.setItem(
      "kirfit_guest_nutrition_v1",
      JSON.stringify({
        profile: {
          heightCm: 180,
          goalWeightKg: null,
          proteinTargetMode: "manual",
          manualProteinTargetGrams: 100,
        },
        entries: [{
          id: "decimal-meal",
          occurredAt: `${localDate()}T12:00:00`,
          mealType: "lunch",
          title: "Decimal meal",
          consumedPercent: 100,
          calories: 100,
          proteinGrams: 0.2,
          fatGrams: 0.2,
          carbsGrams: 0.2,
          fiberGrams: 0.2,
          items: [],
        }],
      }),
    );
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([{
      analysisId: "decimal-analysis",
      status: "completed",
      occurredOn: localDate(),
      createdAt: new Date().toISOString(),
      result: {
        summary: "Decimal estimate",
        foods: [{
          name: "Small serving",
          portion: { estimatedGrams: 1 },
          calories: { estimate: 1 },
          proteinGrams: { estimate: 0.1 },
          fatGrams: { estimate: 0.1 },
          carbsGrams: { estimate: 0.1 },
          fiberGrams: { estimate: 0.1 },
        }],
        assumptions: [],
        clarificationQuestions: [],
      },
    }]), { status: 200, headers: { "Content-Type": "application/json" } })));

    render(<Nutrition />);
    await screen.findByText("Decimal estimate");
    for (const label of ["Fat, g", "Carbs, g", "Fiber, g"]) {
      expect(screen.getByText(label).closest("span")?.querySelector("b")?.textContent).toBe("0.3");
    }
    expect(screen.getByText("0.3 / 100 g")).toBeTruthy();
    expect(document.body.textContent).not.toContain("0.30000000000000004");
  });

  it("keeps a deleted guest meal out of the diary when thumbnail and cleanup requests fail", async () => {
    const job = {
      analysisId: "stale-guest-photo",
      status: "completed",
      createdAt: new Date().toISOString(),
      thumbnailUrl: "/api/nutrition/photos/stale-guest-photo/thumbnail",
      result: {
        summary: "Guest rice",
        foods: [{ name: "Rice", estimatedGrams: 100, calories: 130, proteinGrams: 3 }],
      },
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/photos") && !init?.method) return Response.json([job]);
      return new Response(null, { status: 503 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const view = render(<Nutrition />);
    fireEvent.click(await screen.findByRole("button", { name: /guest rice.*ready/i }));
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "200" } });
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    fireEvent.click(await screen.findByRole("button", { name: /guest rice.*260 kcal/i }));
    expect(fetchMock).toHaveBeenCalledWith(job.thumbnailUrl, expect.anything());
    fireEvent.click(screen.getByRole("button", { name: /^delete$/i }));
    const confirmation = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirmation).getByRole("button", { name: /^delete$/i }));
    await screen.findByText("No food recorded for this day.");
    expect(fetchMock).toHaveBeenCalledWith("/api/nutrition/photos/stale-guest-photo",
      expect.objectContaining({ method: "DELETE" }));

    view.unmount();
    render(<Nutrition />);
    await screen.findByText("No food recorded for this day.");
    expect(screen.getByText("0 / — g")).toBeTruthy();
    expect(screen.queryByText("Guest rice")).toBeNull();
    expect(JSON.parse(localStorage.getItem("kirfit_guest_nutrition_v1") || "{}").entries).toEqual([]);
  });

  it("deletes a photo analysis only from details after confirmation", async () => {
    let deleted = false;
    const job = {
      analysisId: "analysis-safe-delete",
      status: "completed",
      occurredOn: localDate(),
      createdAt: new Date().toISOString(),
      result: {
        summary: "Meal to delete",
        foods: [{
          name: "Food",
          portion: { estimatedGrams: 100 },
          calories: { estimate: 200 },
          proteinGrams: { estimate: 20 },
          fatGrams: { estimate: 8 },
          carbsGrams: { estimate: 15 },
          fiberGrams: { estimate: 2 },
        }],
        assumptions: [],
        clarificationQuestions: [{ id: "oil", question: "Oil?" }],
        sources: [{
          title: "Product source",
          url: "https://example.com/product",
        }],
      },
    };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/nutrition/photos") && !init?.method) {
        return new Response(JSON.stringify(deleted ? [] : [job]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith(`/api/nutrition/photos/${job.analysisId}`) && init?.method === "DELETE") {
        deleted = true;
        return new Response(null, { status: 204 });
      }
      return new Response("{}", { status: 404 });
    }));

    render(<Nutrition />);
    const cardButton = await screen.findByRole("button", { name: /meal to delete.*ready/i });
    expect(screen.queryByLabelText("Delete pending photo")).toBeNull();
    expect(deleted).toBe(false);

    fireEvent.click(cardButton);
    const details = await screen.findByRole("dialog");
    expect(within(details).getByRole("link", { name: "Product source" }).getAttribute("href"))
      .toBe("https://example.com/product");
    const detailsPanel = details.firstElementChild!;
    expect(detailsPanel.lastElementChild?.classList.contains("nutrition-delete")).toBe(true);
    fireEvent.click(within(details).getByRole("button", { name: /^delete$/i }));
    const confirmation = await screen.findByRole("alertdialog");
    expect(within(confirmation).getByText("Delete this photo analysis?")).toBeTruthy();
    expect(deleted).toBe(false);

    fireEvent.click(within(confirmation).getByRole("button", { name: /^delete$/i }));
    await waitFor(() => expect(deleted).toBe(true));
    await waitFor(() => expect(screen.queryByText("Meal to delete")).toBeNull());
  });
});
