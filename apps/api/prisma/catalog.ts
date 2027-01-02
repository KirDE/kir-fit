export const insignia = "Life Fitness Insignia";
export const selection = "Technogym Selection 900";
export const xpress = "BodyCraft XPress";
export const machineSeries = [insignia, selection, xpress];

export const series = (id: string) =>
  id.startsWith("xpress-") ? xpress : id.startsWith("tg900-") ? selection : insignia;

export const hasCatalogImage = (id: string) => series(id) !== xpress;

export const catalogImage = (id: string, name: string) => ({
  path: `/exercise-images/${id}.webp`,
  caption: `${series(id)} · ${name}`,
});
