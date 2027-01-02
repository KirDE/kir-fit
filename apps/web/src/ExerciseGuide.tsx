import { getLanguage, tr } from "./i18n";
import type { Exercise } from "./types";
import videos from "./exerciseVideos.json";

const exerciseVideos = new Map(Object.entries(videos));

export function ExerciseVideoLink({ id }: { id: string }) {
  const url = exerciseVideos.get(id);
  if (!url) return null;
  const tennis = id === "xpress-tennis-forehand" || id === "xpress-tennis-backhand";
  const label = tr(tennis ? "tennisVideo" : "exerciseVideo");
  return (
    <a className="exercise-video" href={url} target="_blank" rel="noopener noreferrer" aria-label={label}>
      <svg width="28" height="20" viewBox="0 0 28 20" aria-hidden="true">
        <rect width="28" height="20" rx="5" fill="#f00" />
        <path d="M11 5.5v9l8-4.5z" fill="#fff" />
      </svg>
    </a>
  );
}

const muscleNames: Record<string, { de: string; ru: string }> = {
  "Quadriceps": { de: "Quadrizeps", ru: "Квадрицепсы" },
  "Glutes": { de: "Gesäßmuskeln", ru: "Ягодичные" },
  "Hamstrings": { de: "Oberschenkelrückseite", ru: "Задняя поверхность бедра" },
  "Chest": { de: "Brust", ru: "Грудные" },
  "Triceps": { de: "Trizeps", ru: "Трицепс" },
  "Front delts": { de: "Vordere Deltamuskeln", ru: "Передние дельты" },
  "Lats": { de: "Breiter Rückenmuskel", ru: "Широчайшие" },
  "Biceps": { de: "Bizeps", ru: "Бицепс" },
  "Upper back": { de: "Oberer Rücken", ru: "Верх спины" },
  "Mid back": { de: "Mittlerer Rücken", ru: "Средняя часть спины" },
  "Shoulders": { de: "Schultern", ru: "Плечи" },
  "Gluteus maximus": { de: "Großer Gesäßmuskel", ru: "Большая ягодичная мышца" },
  "Gluteus medius": { de: "Mittlerer Gesäßmuskel", ru: "Средняя ягодичная мышца" },
  "Calves": { de: "Waden", ru: "Икры" },
  "Rectus abdominis": { de: "Gerader Bauchmuskel", ru: "Прямая мышца живота" },
  "Spinal erectors": { de: "Rückenstrecker", ru: "Разгибатели позвоночника" },
  "Soleus": { de: "Schollenmuskel", ru: "Камбаловидная мышца" },
  "Gastrocnemius": { de: "Zwillingswadenmuskel", ru: "Икроножная мышца" },
  "Abductors": { de: "Abduktoren", ru: "Отводящие мышцы бедра" },
  "Adductors": { de: "Adduktoren", ru: "Приводящие мышцы бедра" },
  "Obliques": { de: "Schräge Bauchmuskeln", ru: "Косые мышцы живота" },
  "Trapezius": { de: "Trapezmuskel", ru: "Трапециевидная мышца" },
  "Rhomboids": { de: "Rautenmuskeln", ru: "Ромбовидные мышцы" },
  "Deltoids": { de: "Deltamuskeln", ru: "Дельтовидные мышцы" },
  "Forearms": { de: "Unterarme", ru: "Предплечья" },
  "Pectoralis major": { de: "Großer Brustmuskel", ru: "Большая грудная мышца" },
  "Pectoralis minor": { de: "Kleiner Brustmuskel", ru: "Малая грудная мышца" },
  "Upper abdominals": { de: "Obere Bauchmuskeln", ru: "Верхняя часть пресса" },
  "Hip flexors": { de: "Hüftbeuger", ru: "Сгибатели бедра" },
  "Rear delts": { de: "Hintere Deltamuskeln", ru: "Задние дельты" },
};

export function ExerciseGuide({ exercise }: { exercise: Exercise }) {
  return (
    <>
      <ExerciseVideoLink id={exercise.id} />
      <ExerciseGuideText exercise={exercise} />
    </>
  );
}

export function ExerciseGuideText({ exercise }: { exercise: Exercise }) {
  const language = getLanguage();
  const description = (language === "ru" ? exercise.descriptionRu : language === "de" ? exercise.descriptionDe : null)
    || exercise.description;
  const instructions = (language === "ru" ? exercise.instructionsRu : language === "de" ? exercise.instructionsDe : null)
    || exercise.instructions;
  const targets = exercise.targetMuscles.map((name) =>
    language === "en" ? name : muscleNames[name]?.[language] ?? name);
  return (
    <>
      {description && <p>{description}</p>}
      {instructions && <p>{instructions}</p>}
      {targets.length > 0 && <p><b>{tr("targets")}:</b> {targets.join(", ")}</p>}
    </>
  );
}
