type HistoryWorkout = {
  id: string;
  template?: { name: string } | null;
  startedAt: Date | string;
  finishedAt?: Date | string | null;
  exercises: {
    exercise: { id: string; nameEn: string } | null;
    customName?: string | null;
    measurementUnit: string;
    sets: {
      setNumber: number;
      weight: number | { toNumber(): number };
      reps: number;
      rir: number | null;
      completedAt: Date | string;
    }[];
  }[];
};

// Keep account and guest exports independent of display language and storage metadata.
export function exportWorkout(workout: HistoryWorkout) {
  return {
    id: workout.id,
    name: workout.template?.name ?? null,
    startedAt: workout.startedAt,
    finishedAt: workout.finishedAt ?? null,
    exercises: workout.exercises
      .filter((entry) => entry.sets.length)
      .map(({ exercise, customName, measurementUnit, sets }) => ({
        exerciseId: exercise?.id ?? null,
        name: exercise?.nameEn ?? null,
        customName: customName ?? null,
        measurementUnit,
        sets: sets.map(({ setNumber, weight, reps, rir, completedAt }) => ({
          setNumber, weight: Number(weight), reps, rir: rir ?? null, completedAt,
        })),
      })),
  };
}
