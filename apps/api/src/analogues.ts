// Match the movement, never the translated display name or the weight stack.
// Dual-function Insignia machines can have several single-function alternatives.
const equivalents: Record<string, string[]> = {
  "leg-press": ["leg-press"],
  "chest-press": ["chest-press"],
  "lat-pulldown": ["lat-machine", "pulldown", "vertical-traction"],
  "seated-row": ["low-row", "pulley", "upper-back"],
  "leg-curl": ["leg-curl", "prone-leg-curl"],
  "shoulder-press": ["shoulder-press"],
  "triceps-pushdown": ["arm-extension"],
  "biceps-curl": ["arm-curl"],
  "pectoral-fly-rear-deltoid": ["pectoral", "reverse-fly"],
  "lateral-raise": ["delts-machine", "multi-flight"],
  "triceps-extension": ["arm-extension"],
  "leg-extension": ["leg-extension"],
  "calf-extension": ["standing-calf"],
  glute: ["glute-press", "multi-hip"],
  "glute-bridge": ["hip-thrust"],
  "hip-abductor-adductor": ["abductor", "adductor", "multi-hip"],
  "hip-adduction": ["adductor", "multi-hip"],
  "sit-stand-hip-abductor": ["abductor", "multi-hip"],
  abdominal: ["abdominal-crunch", "total-abdominal"],
  "abdominal-advanced": ["total-abdominal", "abdominal-crunch"],
  "back-extension": ["lower-back"],
  "torso-rotation": ["rotary-torso"],
};

const pairs = Object.entries(equivalents).flatMap(([life, models]) =>
  models.map((model) => [life, `tg900-${model}`] as const));

export const analogueIds = (id: string) => pairs.flatMap(([life, techno]) =>
  id === life ? [techno] : id === techno ? [life] : []);
