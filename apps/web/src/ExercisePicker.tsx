import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeftRight, Info, Plus, Search, X } from "lucide-react";
import { insignia, machineSeries, series } from "../../api/prisma/catalog";
import { analogueIds } from "../../api/src/analogues";
import { api } from "./api";
import { ExerciseGuideText, ExerciseVideoLink } from "./ExerciseGuide";
import { exerciseName, tr } from "./i18n";
import type { Exercise } from "./types";

const seriesKey = "kirfit_machine_series";
function rememberedSeries() {
  const saved = localStorage.getItem(seriesKey);
  return saved && (machineSeries.includes(saved) || saved === "all") ? saved : insignia;
}

function ExercisePreview({ exercise, onClose }: { exercise: Exercise; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const name = exerciseName(exercise);
  useLayoutEffect(() => {
    const preview = dialog.current!;
    preview.showModal();
    return () => preview.close();
  }, []);

  return (
    <dialog className="exercise-preview" ref={dialog} aria-label={name}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="settings-popup-title">
        <div>
          <b>{name}</b>
          <span className="machine-series">{series(exercise.id)}</span>
        </div>
        <ExerciseVideoLink id={exercise.id} />
        <button type="button" aria-label={tr("close")} onClick={onClose}><X /></button>
      </div>
      <img src={exercise.images[0]?.path || "/icon.svg"} alt={name} />
      <div className="image-lightbox-content">
        <ExerciseGuideText exercise={exercise} />
      </div>
    </dialog>
  );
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
  const [preview, setPreview] = useState<Exercise>();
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
            {machineSeries.map((name) => <option key={name} value={name}>{name}</option>)}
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
          {matches?.map((item) => {
            const name = exerciseName(item);
            const label = filter === "all" || replace ? `${name} · ${series(item.id)}` : name;
            return (
              <div key={item.id} className="exercise-picker-tile">
                <button className="workout-machine-tile" type="button" aria-label={label}
                  disabled={adding} onClick={() => void add(item)}>
                  <img src={item.images[0]?.path || "/icon.svg"} alt="" loading="lazy" />
                  <span className="workout-machine-name">{name}</span>
                  <span className="machine-series">{series(item.id)}</span>
                  <ActionIcon className="exercise-picker-plus" aria-hidden="true" strokeWidth={3} />
                </button>
                <button className="exercise-picker-info" type="button" aria-haspopup="dialog"
                  aria-label={`${tr("exerciseInfo")}: ${label}`} disabled={adding} onClick={() => setPreview(item)}>
                  <Info aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      </div>
      {preview && <ExercisePreview exercise={preview} onClose={() => setPreview(undefined)} />}
    </dialog>
  );
}
