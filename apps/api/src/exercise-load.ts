export const maxXpressLevel = 20;

export const isXpress = (id: string) => id.startsWith("xpress-");

export const usesXpressLevels = (id: string, unit: string) =>
  isXpress(id) && unit === "units";

export const validXpressLevel = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= maxXpressLevel;

export function loadSettings(
  id: string,
  increment: number,
  measurementUnit: "kg" | "units" = isXpress(id) ? "units" : "kg",
) {
  return { measurementUnit, increment: usesXpressLevels(id, measurementUnit) ? 1 : increment };
}
