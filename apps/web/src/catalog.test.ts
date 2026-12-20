import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { analogueIds } from "../../api/src/analogues";
import sources from "../public/exercise-images/SOURCES.json";
import { guestApi } from "./guest";
import type { Exercise } from "./types";

it("matches every machine to a unique local manufacturer photo and catalogue ID", async () => {
  const machines: Exercise[] = await guestApi("/exercises");
  const ids = machines.map((item) => item.id);
  expect(ids.sort()).toEqual(sources.map((source) => source.id).sort());
  expect(new Set(sources.map((source) => source.sha256)).size).toBe(51);
  const techno = sources.filter((source) => source.copyright === "Technogym");
  expect(techno).toHaveLength(28);
  expect(new Set(techno.map((source) => source.model)).size).toBe(28);
  for (const machine of machines) {
    const source = sources.find((item) => item.id === machine.id)!;
    const isTechno = source.copyright === "Technogym";
    const series = isTechno ? "Technogym Selection 900" : "Life Fitness Insignia";
    expect(machine.images[0]).toEqual({
      path: `/exercise-images/${source.asset}`, caption: `${series} · ${machine.nameEn}`,
    });
    const file = readFileSync(new URL(`../public/exercise-images/${source.asset}`, import.meta.url));
    expect(createHash("sha256").update(file).digest("hex")).toBe(source.sha256);
    if (!isTechno) continue;
    expect(source.productUrl).toContain(`selection-900-${machine.id.slice(6)}_${source.model}.html`);
    for (const text of [machine.nameEn, machine.nameRu, machine.nameDe, machine.description,
      machine.descriptionRu, machine.descriptionDe, machine.instructions, machine.instructionsRu, machine.instructionsDe])
      expect(text?.trim()).toBeTruthy();
    const alternatives = analogueIds(machine.id);
    expect(alternatives.length).toBeGreaterThan(0);
    for (const id of alternatives) {
      expect(ids).toContain(id);
      expect(id.startsWith("tg900-")).toBe(false);
      expect(analogueIds(id)).toContain(machine.id);
    }
  }
});
