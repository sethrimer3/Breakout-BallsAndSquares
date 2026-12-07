/** One section is nine characters on the Escape hallway lattice. */
export const INFILTRATE_SECTION_CELLS = 63;
const VAULT_CELL = 47;

/**
 * Ordered by discovery, with longer spacing deeper into the corridor. IDs also
 * drive FIND. The first cache is section 1 (~90 cells past the landing spot),
 * and each area (tier, 1000 cells: see INFILTRATE.firstAreaCells/tierLength)
 * ends at a keycard bulkhead: tier 2 at section 15, tier 3 at section 31.
 */
const VAULTS = [
  [1, "z1-core-primary"], [3, "z1-core-soldier-1"], [5, "z1-core-resources"],
  [7, "z1-special-1"], [9, "z1-special-3"], [11, "z1-core-blight"], [13, "z1-special-4"],
  [15, "z1-core-keycard-t2"], [17, "z1-core-soldier-2"], [19, "z2-secondary-grenade"],
  [22, "z1-special-2"], [25, "z1-core-flashlight"],
  [28, "z2-core-secondary"], [31, "z1-core-keycard-t3"], [35, "z2-special-1"],
  [39, "z2-core-soldier-3"], [43, "z2-secondary-turret"], [47, "z2-special-2"],
  [51, "z1-core-keycard-t4"], [56, "z2-special-3"], [61, "z1-core-map"],
  [66, "z1-core-cartography"], [71, "z1-core-air"], [76, "z1-core-formations"],
  [82, "z2-core-soldier-4"], [88, "z2-special-4"], [94, "z2-core-soldier-5"],
  [100, "z2-core-keycard-t6"], [107, "z3-special-2"], [114, "z3-special-3"], [121, "z3-special-1"],
] as const;

export interface InfiltrateMilestone { id: string; distance: number }

/**
 * Access checkpoints: a sealed bulkhead of keycard doors spans the whole
 * corridor, `layers` cells deep, with the vault holding that tier's keycard
 * right behind it. Breaking through by force is the test; owning the card
 * afterwards slides the whole bulkhead open with one shot.
 */
export interface InfiltrateCheckpoint { tier: number; section: number; id: string }
export const INFILTRATE_CHECKPOINTS: readonly InfiltrateCheckpoint[] = [
  { tier: 2, section: 15, id: "z1-core-keycard-t2" },
  { tier: 3, section: 31, id: "z1-core-keycard-t3" },
];
/** Bulkhead placement inside its section (along-axis cells). */
export const CHECKPOINT_DOOR = { x0: 30, layers: 6 } as const;

export function infiltrateCheckpointAt(section: number): InfiltrateCheckpoint | undefined {
  return INFILTRATE_CHECKPOINTS.find((cp) => cp.section === section);
}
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

/**
 * Where a run starts: the farthest cache this profile has opened, or 0 for
 * the landing spot at the very start of the corridor.
 */
export function infiltrateRespawnDistance(claims: readonly string[]): number {
  let best = 0;
  for (const milestone of INFILTRATE_MILESTONES) if (claims.includes(milestone.id)) best = Math.max(best, milestone.distance);
  return best;
}

/**
 * The first caches are held by a few small Blight mites; full Blight Wardens
 * start guarding at cache `wardensFrom` (1-based).
 */
export const INFILTRATE_GUARDS = { wardensFrom: 5, firstMites: 2, laterMites: 3 } as const;

export function infiltrateGuardRoster(id: string): { kind: "warden" | "mite"; count: number } | null {
  const index = INFILTRATE_MILESTONES.findIndex((milestone) => milestone.id === id);
  if (index < 0) return null;
  if (index + 1 >= INFILTRATE_GUARDS.wardensFrom) return { kind: "warden", count: 2 };
  return { kind: "mite", count: index === 0 ? INFILTRATE_GUARDS.firstMites : INFILTRATE_GUARDS.laterMites };
}
