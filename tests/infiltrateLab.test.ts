import { describe, expect, it } from "vitest";
import { INFILTRATE_WORLD_SEED } from "../src/core/WorldSeed";
import { SaveManager, type StorageLike } from "../src/progression/SaveManager";
import { needsSpecial, SPECIAL_UNLOCKS } from "../src/progression/specialUnlocks";
import { BlightWardenSystem } from "../src/systems/BlightWardens";
import { SpecialUpgradeSystem } from "../src/systems/SpecialUpgrades";
import { collapseStrength, infiltrateSectionKind } from "../src/world/InfiltrateLab";
import {
  CHECKPOINT_DOOR, INFILTRATE_CHECKPOINTS, INFILTRATE_MILESTONES, INFILTRATE_SECTION_CELLS, nextInfiltrateMilestone,
} from "../src/world/InfiltrateMilestones";
import { InfiltrateWorld, type InfiltrateAxis } from "../src/world/InfiltrateWorld";
import { MAT, PixelWorld } from "../src/world/PixelWorld";
import { DoorSystem } from "../src/world/DoorSystem";

function strip(axis: InfiltrateAxis = "x", band = 40, claims: string[] = []) {
  const w = new PixelWorld({
    width: axis === "x" ? 672 : 72, height: axis === "y" ? 672 : 72, cellSize: 8, roomSize: 10,
  });
  const inf = new InfiltrateWorld(w, axis, band, undefined, claims);
  inf.reset();
  return { w, inf };
}

describe("streamed Infiltrate lab", () => {
  it("places a guarded vault at its fixed distance and skips a claimed vault on subsequent runs", () => {
    const first = INFILTRATE_MILESTONES[0];
    const storage = new Map<string, string>();
    const store: StorageLike = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => { storage.set(k, v); } };
    let profile = new SaveManager(store, "infiltrate");
    const { w, inf } = strip();
    const spot = w.upgradeSpots.find((entry) => entry.id === first.id)!;
    expect(inf.distanceAt(inf.alongOf(spot.cx, spot.cy))).toBe(first.distance);
    expect(w.blightCores.some((core) => core.milestone === first.id)).toBe(true);
    expect(Object.keys(SPECIAL_UNLOCKS).sort()).toEqual(INFILTRATE_MILESTONES.map(({ id }) => id).sort());
    const specials = new SpecialUpgradeSystem(w, () => []);
    const wardens = new BlightWardenSystem(w);
    specials.reset([]);
    wardens.reset(specials.blocks);
    expect(wardens.wardens.filter((entry) => entry.blockId === first.id)).toHaveLength(2);
    expect(wardens.isGuarded(first.id)).toBe(true);
    for (const guard of wardens.wardens) wardens.damage(guard, Infinity, guard.x, guard.y);
    expect(wardens.isGuarded(first.id)).toBe(false);
    expect(needsSpecial(profile.data, SPECIAL_UNLOCKS[first.id])).toBe(true);
    expect(profile.claimInfiltrateMilestone(first.id)).toBe(true);
    expect(profile.claimInfiltrateMilestone(first.id)).toBe(false);
    profile = new SaveManager(store, "infiltrate");
    expect(profile.data.infiltrateClaims).toEqual([first.id]);
    expect(needsSpecial(profile.data, SPECIAL_UNLOCKS[first.id])).toBe(false);
    const claimed = strip("y", 28, profile.data.infiltrateClaims).w;
    expect(claimed.upgradeSpots.some((entry) => entry.id === first.id)).toBe(false);
    expect(claimed.blightCores.some((core) => core.milestone === first.id)).toBe(false);
    expect(nextInfiltrateMilestone(22, profile.data.infiltrateClaims)).toEqual(INFILTRATE_MILESTONES[1]);
    expect(new SaveManager(store, "escape").data.infiltrateClaims).toEqual([]);
  });

  it("uses blended collapse stretches on 15–25% of the run, between 30 and 80 cells each", () => {
    let total = 0;
    const lengths: number[] = [];
    let run = 0;
    for (let d = 0; d < 252 * 55; d++) {
      if (collapseStrength(d, INFILTRATE_WORLD_SEED) > 0) { run++; total++; }
      else if (run) { lengths.push(run); run = 0; }
    }
    if (run) lengths.push(run);
    expect(total / (252 * 55)).toBeGreaterThanOrEqual(0.15);
    expect(total / (252 * 55)).toBeLessThanOrEqual(0.25);
    expect(lengths.every((size) => size >= 30 && size <= 80)).toBe(true);
  });

  it.each([["x", 28], ["y", 41], ["x", 60]] as const)("keeps a route through every streamed slice (%s, width %s)", (axis, band) => {
    const { w, inf } = strip(axis, band);
    while (inf.ensureAhead(490)) { /* request bounded batches */ }
    const first = 22, end = inf.genFront - 1;
    const seen = new Set<number>();
    const queue: [number, number][] = [[first, Math.floor((inf.c0 + inf.c1) / 2)]];
    const visitedSlices = new Set<number>();
    for (let k = 0; k < queue.length; k++) {
      const [a, c] = queue[k];
      const i = inf.idx(a, c);
      // Access bulkheads are the one intended block: walk through them.
      const access = w.mat[i] === MAT.door && w.doors[w.doorId[i] - 1]?.access;
      if (seen.has(i) || !access && w.anySolidInCell(inf.cx(a, c), inf.cy(a, c))) continue;
      seen.add(i);
      visitedSlices.add(a);
      if (a > first) queue.push([a - 1, c]);
      if (a < end) queue.push([a + 1, c]);
      if (c > inf.c0) queue.push([a, c - 1]);
      if (c < inf.c1) queue.push([a, c + 1]);
    }
    expect(Array.from({ length: end - first + 1 }, (_, i) => i + first)
      .filter((a) => !visitedSlices.has(a)).slice(0, 12)).toEqual([]);
    expect(w.mat.some((mat) => mat === MAT.glass)).toBe(true);
    expect(w.doors.some((door) => door.cells.length > 0)).toBe(true);
    expect(w.armored.some((value) => value > 0)).toBe(true);
  });

  it("keeps the chasing Blight moving through a vault generator and through a rebase", () => {
    const { w, inf } = strip("y", 28);
    const core = w.blightCores[0];
    const a = inf.alongOf(core.cx, core.cy), c = inf.crossOf(core.cx, core.cy);
    for (let step = 0; step < 16; step++) inf.grow(1, 8);
    expect(core.alive).toBe(false);
    expect(inf.grownMask[inf.idx(a, c)]).toBe(1);
    expect(inf.front[c]).toBeGreaterThan(a);
    const before = inf.front[c];
    const shift = a - 10;
    inf.rebase(shift);
    expect(inf.front[c]).toBe(before - shift);
    expect(inf.grownMask[inf.idx(a - shift, c)]).toBe(1);
    inf.grow(1, 8);
    expect(inf.front[c]).toBeGreaterThan(before - shift);
  });

  it("produces the same slice after rebasing, across orientations and different stream schedules", () => {
    const x = strip("x", 40);
    const y = strip("y", 40);
    while (x.inf.ensureAhead(490)) {}
    while (y.inf.ensureAhead(500)) {}
    x.inf.rebase(380);
    while (x.inf.ensureAhead(230)) {}
    const features = (s: ReturnType<typeof strip>, distance: number) => {
      const a = distance - s.inf.offset;
      return Array.from({ length: s.inf.band }, (_, row) => {
        const i = s.inf.idx(a, s.inf.c0 + row);
        const cx = s.inf.cx(a, s.inf.c0 + row), cy = s.inf.cy(a, s.inf.c0 + row);
        const sub = cy * 2 * s.w.subWidth + cx * 2;
        const subcells = s.inf.axis === "x" ? [sub, sub + 1, sub + s.w.subWidth, sub + s.w.subWidth + 1] :
          [sub, sub + s.w.subWidth, sub + 1, sub + s.w.subWidth + 1];
        return [s.w.health[i], s.w.wall[i], s.w.decor[i], s.w.mat[i], s.w.tint[i], s.w.tierMap![i], s.w.armored[i],
          ...subcells.map((j) => s.w.subHealth[j])];
      });
    };
    for (let d = 380; d < 610; d++) expect(features(x, d)).toEqual(features(y, d));
  });

  it.each([["x", 28], ["y", 44]] as const)("seals tier 2 and tier 3 keycard vaults behind full-width access bulkheads (%s, width %s)", (axis, band) => {
    const { w, inf } = strip(axis, band);
    while (inf.ensureAhead(490)) { /* stream past both checkpoints */ }
    expect(INFILTRATE_CHECKPOINTS.map((cp) => cp.tier)).toEqual([2, 3]);
    for (const cp of INFILTRATE_CHECKPOINTS) {
      const start = cp.section * INFILTRATE_SECTION_CELLS + CHECKPOINT_DOOR.x0;
      const door = w.doors.find((d) => d.access && d.tier === cp.tier)!;
      expect(door).toBeDefined();
      expect(door.cells).toHaveLength(CHECKPOINT_DOOR.layers * inf.band);
      expect(CHECKPOINT_DOOR.layers).toBeGreaterThanOrEqual(5);
      // Every cross line of every layer is door: no way around it.
      for (let layer = 0; layer < CHECKPOINT_DOOR.layers; layer++) {
        for (let c = inf.c0; c <= inf.c1; c++) {
          const i = inf.idx(start + layer - inf.offset, c);
          expect(w.mat[i]).toBe(MAT.door);
          expect(w.doorId[i]).toBe(door.id);
          expect(w.health[i]).toBe(w.maxHealthAt(inf.cx(start + layer, c), inf.cy(start + layer, c)));
        }
      }
      // The keycard's gold block sits right behind it, before the next section.
      const spot = w.upgradeSpots.find((s) => s.id === cp.id)!;
      const along = inf.distanceAt(inf.alongOf(spot.cx, spot.cy));
      expect(along).toBeGreaterThan(start + CHECKPOINT_DOOR.layers);
      expect(along).toBeLessThan((cp.section + 1) * INFILTRATE_SECTION_CELLS);
      expect(SPECIAL_UNLOCKS[cp.id]).toBe(`keycard_t${cp.tier}`);
    }
    // Tier 2 bulkhead cells are tier 2 doors: 75 HP each, not terrain tier.
    const t2 = w.doors.find((d) => d.access && d.tier === 2)!;
    const i = t2.cells[0], x = i % w.width;
    expect(w.health[i]).toBe(w.maxHealthAt(x, (i - x) / w.width));
  });

  it("opens a whole bulkhead with one keycard hit once the card is owned", () => {
    const { w, inf } = strip("x", 32);
    while (inf.ensureAhead(300)) { /* stream to the tier 2 checkpoint */ }
    const door = w.doors.find((d) => d.access && d.tier === 2)!;
    const doors = new DoorSystem(w);
    w.keycardTier = 1;
    expect(doors.tryOpen(door)).toBe(false);
    w.keycardTier = 2;
    expect(doors.tryOpen(door)).toBe(true);
    for (let t = 0; t < 40; t++) doors.update(0.25);
    expect(door.cells.every((cell) => w.health[cell] === 0)).toBe(true);
  });

  it("mixes office, great hall and cell block floor plans", () => {
    const kinds = Array.from({ length: 120 }, (_, k) => infiltrateSectionKind(k, INFILTRATE_WORLD_SEED));
    for (const kind of ["offices", "atrium", "cells", "checkpoint"] as const) expect(kinds).toContain(kind);
    expect(kinds.some((kind, k) => kind === "atrium" && kinds[k + 1] === "atrium")).toBe(false);
  });
});
