export const insignia = "Life Fitness Insignia";
export const selection = "Technogym Selection 900";

export const series = (id: string) => id.startsWith("tg900-") ? selection : insignia;

export const catalogImage = (id: string, name: string) => ({
  path: `/exercise-images/${id}.webp`,
  caption: `${series(id)} · ${name}`,
});
