import React, { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, ArrowUp, ArrowDown, Ellipsis, Minus, Plus, Trash2, X } from "lucide-react";
import { series } from "../../api/prisma/catalog";
import { analogueIds } from "../../api/src/analogues";
import { isXpress, loadSettings, usesXpressLevels } from "../../api/src/exercise-load";
import { ExercisePicker } from "./ExercisePicker";
import { api } from "./api";
import { exerciseName, tr } from "./i18n";
import type { Exercise } from "./types";

type PlanEntry = { exerciseId: string; sets: number; minReps: number; maxReps: number; restSeconds: number; increment: number; measurementUnit: "kg" | "units" };
type Plan = { id: string; name: string; exercises: PlanEntry[] };
type Draft = Omit<Plan, "id"> & { id?: string };
type Assignment = { weekday: number; templateId: string };
type Program = { templates: Plan[]; assignments: Assignment[]; preferredWeekdays: number[] };
export function WorkoutPlans({ exercises, weekdays }: { exercises: Exercise[]; weekdays: { value: number; name: string }[] }) {
  const [program, setProgram] = useState<Program>();
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [scheduleSaved, setScheduleSaved] = useState(false);
  const load = () => {
    setError("");
    api("/settings/program").then((data) => { setProgram(data); setAssignments(data.assignments); })
      .catch(() => setError(tr("workoutSettingsError")));
  };
  useEffect(load, []);
  return <>
    <section className="card workout-plans" aria-label={tr("workoutPlans")}>
      <p className="eyebrow">{tr("workoutPlans")}</p>
      <p>{tr("planChangesFutureOnly")}</p>
      {error && <p className="error" role="alert">{error}</p>}
      {!program && <button type="button" onClick={load}>{tr("retry")}</button>}
      {program?.templates.map((plan) => <div className="workout-plan-summary" key={plan.id}>
        <div><b>{plan.name}</b><small>{plan.exercises.length} {tr("exercises")}</small></div>
        <button type="button" disabled={busy} aria-label={`${tr("editWorkout")}: ${plan.name}`} onClick={() => { setError(""); setDraft(plan); }}>{tr("editWorkout")}</button>
      </div>)}
      {program && <button type="button" className="primary" disabled={busy} onClick={() => { setError(""); setDraft({ name: "", exercises: [] }); }}><Plus size={18} /> {tr("createWorkout")}</button>}
    </section>
    {draft && <PlanEditor initial={draft} exercises={exercises}
      onCancel={() => setDraft(undefined)}
      onSave={(data) => {
        setProgram(data);
        if (draft.id && !data.templates.some((plan) => plan.id === draft.id)) {
          setAssignments(data.assignments);
          setScheduleSaved(false);
        }
        setDraft(undefined);
      }}
    />}
    <section className="card workout-schedule" aria-label={tr("trainingDays")}>
      <p className="eyebrow">{tr("trainingDays")}</p>
      {program && weekdays.map((day) => <label className="workout-day-row" key={day.value}>
        <span>{day.name}</span>
        <select aria-label={`${tr("workoutForDay")}: ${day.name}`} disabled={busy} value={assignments.find((item) => item.weekday === day.value)?.templateId || ""} onChange={(event) => {
          setScheduleSaved(false);
          setAssignments([...assignments.filter((item) => item.weekday !== day.value), ...(event.target.value ? [{ weekday: day.value, templateId: event.target.value }] : [])]);
        }}><option value="">{tr("restDay")}</option>{program.templates.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}</select>
      </label>)}
      {program && <button type="button" className="primary" disabled={busy || !assignments.length} onClick={async () => {
        setBusy(true); setError("");
        try { const data = await api("/settings/program", { method: "PATCH", body: JSON.stringify({ assignments }) }); setProgram(data); setAssignments(data.assignments); setScheduleSaved(true); }
        catch { setError(tr("workoutSettingsError")); }
        finally { setBusy(false); }
      }}>{scheduleSaved ? tr("saved") : tr("saveTrainingDays")}</button>}
    </section>
  </>;
}

const fields = {
  sets: ["planSets", 1, 20, 1],
  restSeconds: ["restTime", 30, 600, 1],
  minReps: ["minReps", 1, 100, 1],
  maxReps: ["maxReps", 1, 100, 1],
  increment: ["weightStep", .001, 100, "any"],
} as const;
type NumericField = keyof typeof fields;
const fieldKeys = Object.keys(fields) as NumericField[];

// Collapsed entries have no mounted inputs for the browser to validate.
function validEntry(entry: PlanEntry) {
  return entry.minReps <= entry.maxReps && fieldKeys.every((key) => {
    const [, min, max, step] = fields[key];
    return entry[key] >= min && entry[key] <= max && (step === "any" || Number.isInteger(entry[key]));
  });
}

function PlanEditor({ initial, exercises, onCancel, onSave }: {
  initial: Draft;
  exercises: Exercise[];
  onCancel: () => void;
  onSave: (program: Program) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const confirmation = useRef<HTMLDialogElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    if (!menuOpen) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) setMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setMenuOpen(false);
      menu.current?.querySelector("button")?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menuOpen]);
  const settings = useRef<HTMLFieldSetElement>(null);
  const [name, setName] = useState(initial.name);
  const [entries, setEntries] = useState(initial.exercises);
  const [expandedId, setExpandedId] = useState<string>();
  const [picking, setPicking] = useState<"add" | "replace">();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const catalog = new Map(exercises.map((item) => [item.id, item]));
  const entryName = (id: string) => {
    const exercise = catalog.get(id);
    return exercise ? exerciseName(exercise) : id;
  };
  const index = entries.findIndex((entry) => entry.exerciseId === expandedId);
  const selected = entries[index];
  const canSave = !!name.trim() && entries.length > 0 && entries.every(validEntry);

  useEffect(() => {
    const editor = dialog.current!;
    // Editing should open on the photos without summoning the mobile keyboard.
    editor.autofocus = !!initial.id;
    editor.showModal();
    return () => editor.close();
  }, [initial.id]);
  useEffect(() => {
    settings.current?.scrollIntoView?.({ block: "nearest" });
  }, [expandedId, index]);

  const changeEntry = (patch: Partial<PlanEntry>) => {
    setEntries(entries.map((entry) => entry === selected ? { ...entry, ...patch } : entry));
  };
  const move = (offset: number) => {
    const next = [...entries];
    [next[index], next[index + offset]] = [next[index + offset], next[index]];
    setEntries(next);
  };
  const add = (exercise: Exercise) => {
    if (picking === "replace") {
      const original = initial.exercises.find((entry) => entry.exerciseId === exercise.id);
      changeEntry({
        exerciseId: exercise.id,
        ...loadSettings(exercise.id, original?.increment ?? exercise.defaultIncrement, original?.measurementUnit),
      });
    } else setEntries([...entries, {
      exerciseId: exercise.id, sets: exercise.defaultSets ?? 2,
      minReps: exercise.minReps ?? 8, maxReps: exercise.maxReps ?? 12,
      restSeconds: exercise.defaultRestSeconds ?? 90,
      ...loadSettings(exercise.id, exercise.defaultIncrement),
    }]);
    setPicking(undefined);
    setExpandedId(exercise.id);
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !canSave) return;
    setBusy(true);
    setError("");
    try {
      const data = await api<Program>(initial.id ? `/settings/workouts/${initial.id}` : "/settings/workouts", {
        method: initial.id ? "PATCH" : "POST",
        body: JSON.stringify({ name, exercises: entries.map(({ exerciseId, sets, minReps, maxReps, restSeconds, increment, measurementUnit }) =>
          ({ exerciseId, sets, minReps, maxReps, restSeconds, increment, measurementUnit })) }),
      });
      onSave(data);
    } catch {
      setError(tr("workoutSettingsError"));
      setBusy(false);
    }
  };

  const removePlan = async () => {
    if (!initial.id || busy) return;
    setBusy(true);
    setError("");
    try {
      const data = await api<Program>(`/settings/workouts/${initial.id}`, { method: "DELETE" });
      confirmation.current?.close();
      onSave(data);
    } catch {
      confirmation.current?.close();
      setError(tr("deleteWorkoutError"));
      setBusy(false);
    }
  };

  const tiles = entries.map((entry, i) => {
    const id = entry.exerciseId;
    const title = entryName(id);
    const expanded = id === expandedId;
    const valid = validEntry(entry);
    return <div key={`tile-${id}`} className="plan-tile">
      <button type="button" className="workout-machine-tile" disabled={busy}
        aria-label={`${tr("exerciseSettings")}: ${title}`} aria-expanded={expanded}
        aria-describedby={`plan-brand-${i} plan-summary-${i}`}
        aria-controls={expanded ? "plan-exercise-settings" : undefined}
        onClick={() => setExpandedId(expanded ? undefined : id)}>
        <img src={catalog.get(id)?.images[0]?.path || "/icon.svg"} alt="" loading="lazy" />
        <span className="workout-machine-name">{i + 1}. {title}</span>
        <span className="machine-series" id={`plan-brand-${i}`}>{series(id)}</span>
        <small id={`plan-summary-${i}`} className={valid ? undefined : "error"}>
          {valid ? `${entry.sets} × ${entry.minReps}–${entry.maxReps} · ${entry.restSeconds} ${tr("secondsShort")}` : tr("invalidExerciseSettings")}
        </small>
      </button>
      <button type="button" className="workout-remove" disabled={busy}
        aria-label={`${tr("removeExercise")}: ${title}`} onClick={() => {
          setEntries(entries.filter((item) => item !== entry));
          if (expanded) setExpandedId(undefined);
        }}>
        <Minus size={20} strokeWidth={3} />
      </button>
    </div>;
  });

  if (selected) {
    const title = entryName(selected.exerciseId);
    const levels = usesXpressLevels(selected.exerciseId, selected.measurementUnit);
    const numberField = (key: NumericField) => {
      const [label, min, max, step] = fields[key];
      return <label>
        {tr(label)}{key === "restSeconds" && ` (${tr("secondsShort")})`}
        <input type="number" required min={key === "maxReps" ? selected.minReps || min : min} max={max} step={step}
          value={Number.isNaN(selected[key]) ? "" : selected[key]}
          onChange={(event) => changeEntry({ [key]: event.target.valueAsNumber })} />
      </label>;
    };
    // Keep keyboard navigation in visual order, just after the selected row.
    const rowEnd = 2 * (Math.floor(index / 2) + 1);
    tiles.splice(rowEnd, 0,
      <fieldset key="settings" className="plan-exercise" id="plan-exercise-settings" ref={settings}
        disabled={busy}>
        <legend>{index + 1}. {title}</legend>
        <div className="plan-exercise-actions">
          <button type="button" disabled={index === 0} aria-label={`${tr("moveUp")}: ${title}`} onClick={() => move(-1)}><ArrowUp size={18} /></button>
          <button type="button" disabled={index === entries.length - 1} aria-label={`${tr("moveDown")}: ${title}`} onClick={() => move(1)}><ArrowDown size={18} /></button>
          <button type="button" aria-label={tr("close")} onClick={() => setExpandedId(undefined)}><X size={18} /></button>
        </div>
        {catalog.has(selected.exerciseId) && analogueIds(selected.exerciseId).some((id) =>
          catalog.has(id) && !entries.some((entry) => entry.exerciseId === id)) && (
          <button type="button" className="machine-replace" onClick={() => setPicking("replace")}>
            <ArrowLeftRight size={17} /> {tr("replaceMachine")}
          </button>
        )}
        <div className="plan-exercise-inputs">
          {numberField("sets")}
          {numberField("restSeconds")}
          <fieldset className="plan-reps">
            <legend>{tr("reps")}</legend>
            {numberField("minReps")}
            {numberField("maxReps")}
          </fieldset>
          {levels ? <label>{tr("levelStep")}<input type="number" value={1} readOnly /></label> : numberField("increment")}
          <label>{tr("loadUnit")}
            <select value={selected.measurementUnit} onChange={(event) =>
              changeEntry(loadSettings(selected.exerciseId, selected.increment, event.target.value as PlanEntry["measurementUnit"]))}>
              <option value="kg">{tr("kg")}</option>
              <option value="units">{tr(isXpress(selected.exerciseId) ? "levels" : "units")}</option>
            </select>
          </label>
        </div>
      </fieldset>
    );
  }

  return <dialog className="workout-plan-editor" ref={dialog} aria-label={initial.id ? tr("editWorkout") : tr("createWorkout")}
    onCancel={(event) => { event.preventDefault(); if (!busy && !picking) onCancel(); }}>
    <form onSubmit={save}>
      <div className="plan-editor-heading">
        <label>{tr("workoutName")}
          <input required maxLength={80} value={name} disabled={busy} onChange={(event) => setName(event.target.value)} />
        </label>
        {initial.id && <div className="workout-menu" ref={menu}>
          <button type="button" className="plan-menu-toggle" aria-label={tr("workoutMenu")} aria-expanded={menuOpen}
            disabled={busy} onClick={() => setMenuOpen(!menuOpen)}><Ellipsis /></button>
          {menuOpen && <div>
            <button type="button" className="danger" disabled={busy} onClick={() => {
              setMenuOpen(false);
              menu.current?.querySelector("button")?.focus();
              confirmation.current?.showModal();
            }}>
              <Trash2 /> {tr("deleteWorkout")}
            </button>
          </div>}
        </div>}
      </div>
      <div className="plan-content">
        <p>{tr("planChangesFutureOnly")}</p>
        {!entries.length && <p>{tr("chooseAtLeastOneExercise")}</p>}
        <div className="workout-machine-grid" aria-label={tr("exercises")}>
          {tiles}
        </div>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <button type="button" className="primary workout-add" disabled={busy || entries.length >= 50} onClick={() => setPicking("add")}>
        <Plus /> {tr("addWorkoutExercise")}
      </button>
      <div className="confirm-actions">
        <button type="button" disabled={busy} onClick={onCancel}>{tr("cancel")}</button>
        <button type="submit" className="primary" disabled={busy || !canSave}>{tr("saveWorkout")}</button>
      </div>
    </form>
    {initial.id && <dialog ref={confirmation} role="alertdialog" className="plan-delete-dialog"
      aria-labelledby="plan-delete-title" aria-describedby="plan-delete-description"
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) confirmation.current?.close();
      }}>
      <div className="settings-popup confirm-popup">
        <b id="plan-delete-title">{tr("deleteWorkout")} · {initial.name}</b>
        <p id="plan-delete-description">{tr("deletePlanConfirm")}</p>
        <div className="confirm-actions">
          <button type="button" disabled={busy} onClick={() => confirmation.current?.close()}>{tr("cancel")}</button>
          <button type="button" className="confirm-danger" disabled={busy} onClick={removePlan}>{tr("deleteWorkout")}</button>
        </div>
      </div>
    </dialog>}
    {picking && <ExercisePicker exercises={exercises} includedIds={entries.map((entry) => entry.exerciseId)}
      replace={picking === "replace" ? catalog.get(selected.exerciseId) : undefined}
      onClose={() => setPicking(undefined)} onAdd={add} />}
  </dialog>;
}
