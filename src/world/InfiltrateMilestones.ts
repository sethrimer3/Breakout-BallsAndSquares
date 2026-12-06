/** One section is nine characters on the Escape hallway lattice. */
export const INFILTRATE_SECTION_CELLS = 63;
const VAULT_CELL = 47;

/** Ordered by discovery, with longer spacing deeper into the corridor. IDs also drive FIND. */
const VAULTS = [
  [0, "z1-core-primary"], [1, "z1-core-soldier-1"], [3, "z1-special-1"],
  [5, "z1-core-resources"], [6, "z1-special-2"], [8, "z1-core-keycard-t2"],
  [10, "z1-special-3"], [12, "z1-core-blight"], [14, "z1-special-4"],
  [16, "z1-core-soldier-2"], [19, "z1-core-keycard-t3"], [22, "z1-core-flashlight"],
  [25, "z2-core-secondary"], [28, "z2-secondary-grenade"], [32, "z2-special-1"],
  [36, "z2-core-soldier-3"], [40, "z2-secondary-turret"], [44, "z2-special-2"],
  [48, "z1-core-keycard-t4"], [53, "z2-special-3"], [58, "z1-core-map"],
  [63, "z1-core-cartography"], [68, "z1-core-air"], [73, "z1-core-formations"],
  [79, "z2-core-soldier-4"], [85, "z2-special-4"], [91, "z2-core-soldier-5"],
  [97, "z2-core-keycard-t6"], [104, "z3-special-2"], [111, "z3-special-3"], [118, "z3-special-1"],
] as const;

export interface InfiltrateMilestone { id: string; distance: number }
export const INFILTRATE_MILESTONES: readonly InfiltrateMilestone[] = VAULTS.map(([section, id]) =>
  ({ id, distance: section * INFILTRATE_SECTION_CELLS + VAULT_CELL }));
const bySection = new Map(VAULTS.map(([section], i) => [section as number, INFILTRATE_MILESTONES[i]]));
const ids = new Set(INFILTRATE_MILESTONES.map((entry) => entry.id));

export function infiltrateMilestoneAt(section: number): InfiltrateMilestone | undefined {
  return bySection.get(section);
}

export function isInfiltrateMilestone(id: string): boolean { return ids.has(id); }

export function nextInfiltrateMilestone(distance: number, claims: readonly string[]): InfiltrateMilestone | undefined {
  return INFILTRATE_MILESTONES.find((milestone) => milestone.distance >= distance && !claims.includes(milestone.id));
}
