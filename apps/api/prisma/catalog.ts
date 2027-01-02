export const insignia = "Life Fitness Insignia";
export const selection = "Technogym Selection 900";
export const xpress = "BodyCraft XPress";
export const machineSeries = [insignia, selection, xpress];

export const series = (id: string) =>
  id.startsWith("xpress-") ? xpress : id.startsWith("tg900-") ? selection : insignia;

const withoutCatalogImage = new Set([
  "xpress-baseball-bat-swing",
  "xpress-football-throw",
  "xpress-hockey-slap-shot",
]);

export const hasCatalogImage = (id: string) => !withoutCatalogImage.has(id);

export const catalogImage = (id: string, name: string) => ({
  path: `/exercise-images/${id}.webp`,
  caption: `${series(id)} · ${name}`,
});
