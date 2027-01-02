import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { series, xpress } from "../../api/prisma/catalog";
import { analogueIds } from "../../api/src/analogues";
import sources from "../public/exercise-images/SOURCES.json";
import videos from "./exerciseVideos.json";
import { guestApi } from "./guest";
import type { Exercise } from "./types";

it("matches catalogue images to unique manufacturer photos and keeps missing images empty", async () => {
  const catalogue: Exercise[] = await guestApi("/exercises");
  const missing = ["xpress-baseball-bat-swing", "xpress-football-throw", "xpress-hockey-slap-shot"];
  expect(catalogue.filter((item) => !item.images.length).map((item) => item.id).sort()).toEqual(missing);
  const machines = catalogue.filter((item) => !missing.includes(item.id));
  const ids = machines.map((item) => item.id);
  expect(ids.sort()).toEqual(sources.map((source) => source.id).sort());
  expect(new Set(sources.map((source) => source.sha256)).size).toBe(96);
  const techno = sources.filter((source) => source.copyright === "Technogym");
  expect(techno).toHaveLength(28);
  expect(new Set(techno.map((source) => source.model)).size).toBe(28);
  for (const machine of machines) {
    const source = sources.find((item) => item.id === machine.id)!;
    expect(machine.images).toEqual([{
      path: `/exercise-images/${source.asset}`, caption: `${series(machine.id)} · ${machine.nameEn}`,
    }]);
    const file = readFileSync(new URL(`../public/exercise-images/${source.asset}`, import.meta.url));
    expect(createHash("sha256").update(file).digest("hex")).toBe(source.sha256);
    if (series(machine.id) === xpress) {
      expect(source.copyright).toBe("BodyCraft");
      const still = ["xpress-standing-calf-raise", "xpress-bowling", "xpress-baseball-throw"].includes(machine.id);
      expect(source.sourcePdf).toBe(still ? "videos.pdf" : "XpressPoster.pdf");
    }
    if (source.copyright !== "Technogym") continue;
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

it("lists all XPress movements from both guides with translated copy only where supplied", async () => {
  const catalogue: Exercise[] = await guestApi("/exercises");
  const entries = catalogue.filter((item) => series(item.id) === "BodyCraft XPress");
  expect(entries).toHaveLength(48);
  expect(new Set(catalogue.map((item) => item.id)).size).toBe(catalogue.length);
  const titlesOnly = [
    "Baseball Bat Swing", "Baseball Throw", "Bowling", "Football Throw", "Hockey Slap Shot", "Standing Calf Raise",
  ];
  expect(entries.filter((item) => !item.description).map((item) => item.nameEn).sort()).toEqual(titlesOnly);
  for (const item of entries) {
    for (const name of [item.nameEn, item.nameDe, item.nameRu]) expect(name?.trim()).toBeTruthy();
    for (const field of [item.description, item.descriptionDe, item.descriptionRu,
      item.instructions, item.instructionsDe, item.instructionsRu]) {
      if (titlesOnly.includes(item.nameEn)) expect(field).toBe("");
      else expect(field?.trim()).toBeTruthy();
    }
  }
});

it("links XPress movements to the matching BODYCRAFT demonstrations", async () => {
  const catalogue: Exercise[] = await guestApi("/exercises");
  const withoutVideo = ["xpress-baseball-bat-swing", "xpress-football-throw", "xpress-hockey-slap-shot"];
  const expected = catalogue.filter(({ id }) => series(id) === xpress && !withoutVideo.includes(id));
  expect(Object.keys(videos).sort()).toEqual(expected.map(({ id }) => id).sort());
  expect(new Set(Object.values(videos)).size).toBe(44);
  for (const url of Object.values(videos)) expect(url).toMatch(/^https:\/\/youtu\.be\/[\w-]{11}$/);
  expect(videos["xpress-standing-calf-raise"]).toBe("https://youtu.be/wtJI5aSEQ0Q");
  expect(videos["xpress-calf-raise"]).toBe("https://youtu.be/SpGFc3tVyLo");
  expect(videos["xpress-leg-press"]).toBe("https://youtu.be/VykBRaacd7Q");
  expect(videos["xpress-bowling"]).toBe("https://youtu.be/3Dsu2YRMC4E");
  expect(videos["xpress-baseball-throw"]).toBe("https://youtu.be/qe4BS-qDn8s");
  expect(videos["xpress-tennis-forehand"]).toBe("https://youtu.be/XBOkIbIKQNw");
  expect(videos["xpress-tennis-backhand"]).toBe(videos["xpress-tennis-forehand"]);
});
