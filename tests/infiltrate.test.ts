import { describe, expect, it } from "vitest";
import { tierHealth } from "../src/config";
import { Soldier } from "../src/entities/Soldier";
import { GAME_MODE_KEY, SAVE_KEY, SaveManager, getSlotKey, type StorageLike } from "../src/progression/SaveManager";
import { engagementRange, InfiltrateSquad, SQUAD } from "../src/systems/InfiltrateSquad";
import { bandCellsFor, INFILTRATE, infiltrateTier, InfiltrateWorld, shiftGrid } from "../src/world/InfiltrateWorld";
import { PixelWorld } from "../src/world/PixelWorld";

class MemStorage implements StorageLike {
  map = new Map<string, string>();
  getItem(k: string): string | null { return this.map.get(k) ?? null; }
  setItem(k: string, v: string): void { this.map.set(k, v); }
  removeItem(k: string): void { this.map.delete(k); }
}

function makeWorld(): PixelWorld {
  return new PixelWorld({ width: 672, height: 672, cellSize: 8, roomSize: 10 });
}

describe("Infiltrate save files", () => {
  it("keeps Escape and Infiltrate progress fully separate", () => {
    const store = new MemStorage();
    const save = new SaveManager(store);
    expect(save.mode).toBe("escape");
    save.data.bank = 500;
    save.save();
    save.setMode("infiltrate");
    expect(save.mode).toBe("infiltrate");
    expect(store.getItem(GAME_MODE_KEY)).toBe("infiltrate");
    expect(save.data.bank).toBe(0);
    save.data.bank = 42;
    save.save();
    expect(store.getItem(getSlotKey(1, "infiltrate"))).toContain('"bank":42');
    expect(JSON.parse(store.getItem(SAVE_KEY)!).bank).toBe(500);
    save.setMode("escape");
    expect(save.data.bank).toBe(500);
    // The last mode is remembered on the next launch.
    save.setMode("infiltrate");
    const reloaded = new SaveManager(store);
    expect(reloaded.mode).toBe("infiltrate");
    expect(reloaded.data.bank).toBe(42);
  });

  it("remembers each mode's own active slot", () => {
    const store = new MemStorage();
    const save = new SaveManager(store);
    save.selectSlot(3);
    save.setMode("infiltrate");
    expect(save.activeSlot).toBe(1);
    save.selectSlot(2);
    save.setMode("escape");
    expect(save.activeSlot).toBe(3);
    save.setMode("infiltrate");
    expect(save.activeSlot).toBe(2);
  });

  it("deleteAllData wipes Infiltrate saves too", () => {
    const store = new MemStorage();
    const save = new SaveManager(store, "infiltrate");
    save.data.bank = 9;
    save.save();
    save.deleteAllData();
    expect(store.getItem(getSlotKey(1, "infiltrate"))).toBeNull();
  });
});

describe("Infiltrate corridor", () => {
  it("sizes the corridor to the screen", () => {
    expect(bandCellsFor(720, 8)).toBe(45);
    expect(bandCellsFor(200, 8)).toBe(INFILTRATE.minBandCells);
    expect(bandCellsFor(4000, 8)).toBe(INFILTRATE.maxBandCells);
  });

  it("walls off the corridor, opens a landing pocket and seeds the Blight wall", () => {
    const w = makeWorld();
    const inf = new InfiltrateWorld(w, "x", 40);
    inf.reset();
    const mid = Math.floor((inf.c0 + inf.c1) / 2);
    expect(w.boundary[inf.idx(100, inf.c0 - 1)]).toBe(1);
    expect(w.solidAt(100, inf.c0 - 1)).toBe(true);
    expect(w.boundary[inf.idx(100, inf.c0)]).toBe(0);
    expect(w.solidAt(INFILTRATE.startCell, mid)).toBe(false);
    for (let c = inf.c0; c <= inf.c1; c++) {
      expect(w.blight[inf.idx(0, c)]).toBe(1);
      expect(inf.front[c]).toBe(INFILTRATE.initialBlight);
    }
    expect(inf.genFront).toBeGreaterThan(INFILTRATE.startCell + 50);
    expect(w.fillTierAt(30, mid)).toBeGreaterThanOrEqual(1);
  });

  it("runs down the screen on portrait (y axis)", () => {
    const w = makeWorld();
    const inf = new InfiltrateWorld(w, "y", 30);
    inf.reset();
    const mid = Math.floor((inf.c0 + inf.c1) / 2);
    expect(w.blight[inf.idx(1, mid)]).toBe(1);
    expect(w.boundary[(100) * w.width + inf.c0 - 1]).toBe(1);
    expect(inf.cy(50, mid)).toBe(50);
  });

  it("streams terrain in ahead of the lead soldier", () => {
    const w = makeWorld();
    const inf = new InfiltrateWorld(w, "x", 40);
    inf.reset();
    const before = inf.genFront;
    let cells = 0;
    for (let i = 0; i < 50; i++) inf.ensureAhead(before, () => cells++);
    expect(inf.genFront).toBe(Math.min(w.width - 2, before + INFILTRATE.genAhead) + 1);
    expect(cells).toBeGreaterThan(0);
    expect(cells % 40).toBe(0);
  });

  it("gets tougher the farther the squad goes", () => {
    let early = 0, late = 0;
    for (let c = 0; c < 40; c++) {
      early += infiltrateTier(20, c, 7);
      late += infiltrateTier(INFILTRATE.firstAreaCells + INFILTRATE.tierLength * 2 + 20, c, 7);
    }
    expect(late / 40).toBeGreaterThan(early / 40 + 2);
    // Area one is one long tier 1 stretch (bar the rare next-tier vein).
    let area1 = 0;
    for (let d = 0; d < INFILTRATE.firstAreaCells - 20; d += 5) for (let c = 0; c < 40; c += 4) area1 += Number(infiltrateTier(d, c, 7) <= 2);
    expect(area1).toBe(Math.ceil((INFILTRATE.firstAreaCells - 20) / 5) * 10);
    expect(infiltrateTier(INFILTRATE.firstAreaCells + 40, 0, 7)).toBeGreaterThanOrEqual(2);
    expect(infiltrateTier(1e7, 0, 7)).toBe(INFILTRATE.maxTier);
  });

  it("grows the Blight wall forward and refills holes shot in it first", () => {
    const w = makeWorld();
    const inf = new InfiltrateWorld(w, "x", 30);
    inf.reset();
    const grown: number[] = [];
    inf.grow(10, 1, (cx) => grown.push(cx));
    expect(grown.length).toBe(300);
    expect(inf.meanFront()).toBeGreaterThan(INFILTRATE.initialBlight + 5);
    // Shoot a hole just behind the front: the next growth on that line fills it.
    const c = inf.c0 + 3;
    const hole = inf.front[c] - 2;
    w.damage(inf.cx(hole, c), inf.cy(hole, c), 1e9);
    expect(w.solidAt(inf.cx(hole, c), inf.cy(hole, c))).toBe(false);
    const front = inf.front[c];
    for (let i = 0; i < 400 && !w.solidAt(inf.cx(hole, c), inf.cy(hole, c)); i++) inf.grow(0.05, 1);
    expect(w.isBlightAt(inf.cx(hole, c), inf.cy(hole, c))).toBe(true);
    expect(inf.front[c]).toBeGreaterThanOrEqual(front);
  });

  it("speeds the wall up after the grace period and when the squad pulls away", () => {
    const w = makeWorld();
    const inf = new InfiltrateWorld(w, "x", 30);
    inf.reset();
    expect(inf.wallSpeed(5, 12, 1, 20)).toBe(0);
    const near = inf.wallSpeed(20, 12, 1, 20);
    const far = inf.wallSpeed(20, 12, 1, 120);
    expect(near).toBeGreaterThan(0);
    expect(far).toBeGreaterThan(near + 5);
    expect(inf.wallSpeed(20, 12, 0.5, 20)).toBeCloseTo(near / 2);
  });

  it("rebases the strip back without changing the terrain the squad sees", () => {
    const w = makeWorld();
    const inf = new InfiltrateWorld(w, "x", 30);
    inf.reset();
    for (let i = 0; i < 200; i++) inf.ensureAhead(500);
    const c = inf.c0 + 5;
    const probe = 450;
    const hp = w.health[inf.idx(probe, c)];
    const tier = w.tierMap![inf.idx(probe, c)];
    const shift = INFILTRATE.rebaseShift;
    inf.rebase(shift);
    expect(inf.offset).toBe(shift);
    expect(w.health[inf.idx(probe - shift, c)]).toBe(hp);
    expect(w.tierMap![inf.idx(probe - shift, c)]).toBe(tier);
    // Freed far end is empty until generated again, corridor walls stay.
    expect(w.health[inf.idx(w.width - 3, c)]).toBe(0);
    expect(w.solidAt(w.width - 3, inf.c0 - 1)).toBe(true);
    // Generation resumes from the shifted front, keyed by total distance.
    expect(inf.distanceAt(probe - shift)).toBe(probe);
  });

  it("shifts grids along either axis", () => {
    const g = new Uint8Array([1, 2, 3, 4, 5, 6]);
    shiftGrid(g, 3, 2, 1, "x");
    expect([...g]).toEqual([2, 3, 0, 5, 6, 0]);
    const h = new Uint8Array([1, 2, 3, 4, 5, 6]);
    shiftGrid(h, 2, 3, 1, "y");
    expect([...h]).toEqual([3, 4, 5, 6, 0, 0]);
  });

  it("uses per-cell tiers for block health", () => {
    const w = makeWorld();
    const inf = new InfiltrateWorld(w, "x", 30);
    inf.reset();
    const i = inf.idx(60, inf.c0 + 2);
    w.tierMap![i] = 3;
    const cx = i % w.width, cy = Math.floor(i / w.width);
    expect(w.fillTierAt(cx, cy)).toBe(3);
    expect(w.maxHealthAt(cx, cy)).toBe(tierHealth(3));
  });
});

describe("Infiltrate squad", () => {
  function corridor(): { w: PixelWorld; inf: InfiltrateWorld; mid: number } {
    const w = makeWorld();
    const inf = new InfiltrateWorld(w, "x", 30);
    inf.reset();
    const mid = Math.floor((inf.c0 + inf.c1) / 2);
    // An empty corridor to test walking and aiming deterministically.
    for (let a = 4; a < 200; a++) for (let c = inf.c0; c <= inf.c1; c++) w.setCell(a, c, 0, "set", true);
    return { w, inf, mid };
  }

  function soldier(x: number, y: number, weapon: "pistol" | "sniper_rifle" | "shotgun" = "pistol", slot = 0): Soldier {
    return new Soldier(x, y, 1, 0, 62.5, weapon, "free", slot, null);
  }

  it("accelerates and brakes smoothly instead of snapping to speed", () => {
    const { w, inf, mid } = corridor();
    const squad = new InfiltrateSquad(w, inf, {}, 14);
    squad.sweepLine = 120;
    const s = soldier(20 * 8, (mid + 0.5) * 8);
    squad.assignLanes([s]);
    squad.update(1 / 60, [s]);
    const first = Math.hypot(squad.velocityOf(s).vx, squad.velocityOf(s).vy);
    const top = s.speed * SQUAD.walkMult;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(top * 0.2);
    for (let i = 0; i < 60; i++) squad.update(1 / 60, [s]);
    expect(Math.hypot(squad.velocityOf(s).vx, squad.velocityOf(s).vy)).toBeGreaterThan(top * 0.8);
    expect(s.vx).toBe(0);
    expect(s.vy).toBe(0);
    // It stops short of the sweep line instead of walking on forever.
    for (let i = 0; i < 60 * 30; i++) squad.update(1 / 60, [s]);
    expect(s.x / 8).toBeLessThan(squad.sweepLine);
    expect(Math.hypot(squad.velocityOf(s).vx, squad.velocityOf(s).vy)).toBeLessThan(top * 0.1);
  });

  it("keeps a weapon's range from its target, varied by soldier", () => {
    const { w, inf, mid } = corridor();
    const squad = new InfiltrateSquad(w, inf, {}, 14);
    squad.sweepLine = 74;
    (squad as unknown as { sweepT: number }).sweepT = 1e9;
    w.setCell(70, mid, 1e6, "set", true);
    const sniper = soldier(45 * 8, (mid + 0.5) * 8, "sniper_rifle", 1);
    const shotgun = soldier(45 * 8, (mid + 0.5) * 8, "shotgun", 2);
    for (const s of [sniper, shotgun]) {
      for (let i = 0; i < 60 * 20; i++) squad.update(1 / 60, [s]);
    }
    const dSniper = 70.5 * 8 - sniper.x, dShotgun = 70.5 * 8 - shotgun.x;
    expect(dSniper).toBeGreaterThan(dShotgun * 2);
    expect(Math.abs(dSniper - engagementRange(sniper, 8))).toBeLessThan(engagementRange(sniper, 8) * 0.3);
    expect(engagementRange(soldier(0, 0, "pistol", 0), 8)).not.toBe(engagementRange(soldier(0, 0, "pistol", 3), 8));
  });

  it("clears the whole width behind the sweep line before advancing", () => {
    const { w, inf, mid } = corridor();
    const squad = new InfiltrateSquad(w, inf, {}, 14);
    squad.sweepLine = 100;
    const line = squad.sweepLine;
    // A block off at the far edge of the width, inside the zone.
    w.setCell(line - 3, inf.c0 + 1, 5, "set", true);
    const s = soldier((line - 6) * 8, (mid + 0.5) * 8);
    const t = squad.chooseTarget(s);
    expect(t.kind).toBe("block");
    expect(Math.floor(t.y / 8)).toBe(inf.c0 + 1);
    // Blocks past the line are not targets yet.
    w.setCell(line - 3, inf.c0 + 1, 0, "destroyed", true);
    w.setCell(line + 2, mid, 5, "set", true);
    expect(squad.chooseTarget(s).kind).toBe("none");
  });

  it("moves the sweep line on only once its strip is clear", () => {
    const { w, inf, mid } = corridor();
    const squad = new InfiltrateSquad(w, inf, {}, 14);
    squad.sweepLine = 100;
    const line = squad.sweepLine;
    for (let a = line - SQUAD.sweepDepth; a < line; a++) for (let c = inf.c0; c <= inf.c1; c += 2) w.setCell(a, c, 5, "set", true);
    const s = soldier((line - SQUAD.sweepDepth - 2) * 8, (mid + 0.5) * 8);
    squad.updateSweep([s]);
    expect(squad.sweepLine).toBe(line);
    for (let a = line - SQUAD.sweepDepth; a < line; a++) for (let c = inf.c0; c <= inf.c1; c++) w.setCell(a, c, 0, "destroyed", true);
    squad.updateSweep([s]);
    expect(squad.sweepLine).toBe(line + SQUAD.sweepStep);
  });

  it("turns on the Blight when it is closer than the nearest block", () => {
    const { w, inf, mid } = corridor();
    const squad = new InfiltrateSquad(w, inf, {}, 14);
    squad.sweepLine = 74;
    w.setCell(70, mid, 5, "set", true);
    w.setCell(56, mid, 3, "grown", true);
    const s = soldier(60 * 8, (mid + 0.5) * 8);
    expect(squad.chooseTarget(s).kind).toBe("blight");
    w.setCell(56, mid, 0, "destroyed", true);
    expect(squad.chooseTarget(s).kind).toBe("block");
  });

  it("focus fire overrides targeting for a few seconds", () => {
    const { w, inf, mid } = corridor();
    const squad = new InfiltrateSquad(w, inf, {}, 14);
    squad.sweepLine = 64;
    w.setCell(60, mid, 5, "set", true);
    const s = soldier(50 * 8, (mid + 0.5) * 8);
    squad.setFocus(55 * 8, (mid - 6) * 8);
    expect(squad.chooseTarget(s).kind).toBe("focus");
    squad.update(SQUAD.focusSeconds + 0.1, []);
    expect(squad.focus).toBeNull();
    expect(squad.chooseTarget(s).kind).toBe("block");
  });

  it("dashes into a block it is stuck on", () => {
    const { w, inf, mid } = corridor();
    // Boxed into a one-cell pocket: a sniper wants to back off to range, can't, and dashes.
    for (let c = inf.c0; c <= inf.c1; c++) { w.setCell(57, c, 1e6, "set", true); w.setCell(59, c, 1e6, "set", true); }
    w.setCell(58, mid - 1, 1e6, "set", true); w.setCell(58, mid + 1, 1e6, "set", true);
    const hits: number[] = [];
    const squad = new InfiltrateSquad(w, inf, { onDashImpact: (_s, nx, _ny, cx) => hits.push(nx, cx) }, 14);
    squad.sweepLine = 64;
    const s = soldier(58.5 * 8, (mid + 0.5) * 8, "sniper_rifle");
    for (let i = 0; i < 60 * 6 && hits.length === 0; i++) squad.update(1 / 60, [s]);
    expect(hits.length).toBeGreaterThan(0);
  });
});
