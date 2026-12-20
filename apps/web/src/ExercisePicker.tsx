import { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, Plus, Search, X } from "lucide-react";
import { insignia, selection, series } from "../../api/prisma/catalog";
import { analogueIds } from "../../api/src/analogues";
import { api } from "./api";
import { exerciseName, tr } from "./i18n";
import type { Exercise } from "./types";

const seriesKey = "kirfit_machine_series";
function rememberedSeries() {
  const saved = localStorage.getItem(seriesKey);
  return saved === selection || saved === "all" ? saved : insignia;
}

export function ExercisePicker({ includedIds, exercises, replace, onClose, onAdd }: {
  replace?: Exercise;
  includedIds: string[];
  exercises?: Exercise[];
  onClose: () => void;
  onAdd: (exercise: Exercise) => void | Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [loaded, setLoaded] = useState<Exercise[] | null>();
  const catalog = exercises ?? loaded;
  const [filter, setFilter] = useState<string>(rememberedSeries);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");

  const load = () => {
    setLoaded(undefined);
    api<Exercise[]>("/exercises").then(setLoaded).catch(() => setLoaded(null));
  };
  useEffect(() => {
    const sheet = dialog.current!;
    sheet.showModal();
    return () => sheet.close();
  }, []);
  useEffect(() => {
    if (!exercises) load();
  }, [exercises]);

  const add = async (exercise: Exercise) => {
    if (adding) return;
    setError("");
    setAdding(true);
    try {
      await onAdd(exercise);
    } catch {
      setError(tr(replace ? "replaceError" : "addExerciseError"));
      setAdding(false);
    }
  };

  const included = new Set(includedIds);
  const alternatives = replace && analogueIds(replace.id);
  const available = catalog?.filter((item) => !included.has(item.id) &&
    (alternatives ? alternatives.includes(item.id) : filter === "all" || series(item.id) === filter));
  const ActionIcon = replace ? ArrowLeftRight : Plus;
  const search = query.trim().toLowerCase();
  const matches = available?.filter((item) => [exerciseName(item), item.nameEn, series(item.id)].some((value) => value.toLowerCase().includes(search)));

  return (
    <dialog
      className="exercise-picker"
      ref={dialog}
      aria-labelledby="exercise-picker-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!adding) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !adding) onClose();
      }}
    >
      <div className="exercise-picker-sheet">
        <div className="settings-popup-title">
          <b id="exercise-picker-title">{tr(replace ? "replaceMachine" : "addWorkoutExercise")}</b>
          <button type="button" aria-label={tr("close")} disabled={adding} onClick={onClose}>
            <X />
          </button>
        </div>
        {replace ? (
          <div className="replace-hint">
            <b>{exerciseName(replace)} · {series(replace.id)}</b>
            <p>{tr("replaceHint")}</p>
          </div>
        ) : (
          <select aria-label={tr("machineSeries")} value={filter} onChange={(event) => {
            setFilter(event.target.value);
            localStorage.setItem(seriesKey, event.target.value);
          }}>
            <option value={insignia}>{insignia}</option>
            <option value={selection}>{selection}</option>
            <option value="all">{tr("allMachines")}</option>
          </select>
        )}
        <label className="exercise-picker-search">
          <Search size={18} />
          <input type="search" aria-label={tr("searchByName")} placeholder={tr("searchByName")}
            value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        {catalog === undefined && <p role="status">{tr("loading")}</p>}
        {catalog === null && (
          <div role="alert">
            <p className="error">{tr("catalogLoadError")}</p>
            <button type="button" className="primary" onClick={load}>{tr("retry")}</button>
          </div>
        )}
        {matches?.length === 0 && (
          <p role="status">{tr(available?.length ? "noExerciseMatches" : replace ? "noAnalogues" : "allExercisesIncluded")}</p>
        )}
        <div className="workout-machine-grid" key={filter + search} aria-busy={adding}>
          {matches?.map((item) => (
            <button key={item.id} className="workout-machine-tile" type="button"
              aria-label={filter === "all" || replace ? `${exerciseName(item)} · ${series(item.id)}` : exerciseName(item)}
              disabled={adding} onClick={() => void add(item)}>
              <img src={item.images[0]?.path || "/icon.svg"} alt="" loading="lazy" />
              <span className="workout-machine-name">{exerciseName(item)}</span>
              <span className="machine-series">{series(item.id)}</span>
              <ActionIcon className="exercise-picker-plus" aria-hidden="true" strokeWidth={3} />
            </button>
          ))}
        </div>
      </div>
    </dialog>
  );
}
