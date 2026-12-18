import { useEffect, useRef, useState } from "react";
import { Plus, Search, X } from "lucide-react";
import { api } from "./api";
import { exerciseName, tr } from "./i18n";
import type { Exercise } from "./types";

export function ExercisePicker({ includedIds, exercises, onClose, onAdd }: {
  includedIds: string[];
  exercises?: Exercise[];
  onClose: () => void;
  onAdd: (exercise: Exercise) => void | Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [loaded, setLoaded] = useState<Exercise[] | null>();
  const catalog = exercises ?? loaded;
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
      setError(tr("addExerciseError"));
      setAdding(false);
    }
  };

  const included = new Set(includedIds);
  const available = catalog?.filter((item) => !included.has(item.id));
  const search = query.trim().toLowerCase();
  const matches = available?.filter((item) => exerciseName(item).toLowerCase().includes(search));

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
          <b id="exercise-picker-title">{tr("addWorkoutExercise")}</b>
          <button type="button" aria-label={tr("close")} disabled={adding} onClick={onClose}>
            <X />
          </button>
        </div>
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
          <p role="status">{tr(available?.length ? "noExerciseMatches" : "allExercisesIncluded")}</p>
        )}
        <div className="workout-machine-grid" key={search} aria-busy={adding}>
          {matches?.map((item) => (
            <button key={item.id} className="workout-machine-tile" type="button"
              disabled={adding} onClick={() => void add(item)}>
              <img src={item.images[0]?.path || "/icon.svg"} alt="" loading="lazy" />
              <span className="workout-machine-name">{exerciseName(item)}</span>
              <Plus className="exercise-picker-plus" aria-hidden="true" strokeWidth={3} />
            </button>
          ))}
        </div>
      </div>
    </dialog>
  );
}
