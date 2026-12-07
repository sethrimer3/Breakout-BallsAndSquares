import { tierHealth } from "../config";
import { hash2, valueNoise } from "../core/math";
import { BOUNDARY_VOID } from "./MapBoundary";
import { DECOR } from "./LabDetails";
import { INFILTRATE_WORLD_SEED } from "../core/WorldSeed";
import { buildInfiltrateLab, collapsedCell, collapseStrength, type InfiltrateLabSection } from "./InfiltrateLab";
import { INFILTRATE_SECTION_CELLS as SECTION, infiltrateMilestoneAt } from "./InfiltrateMilestones";
import { generatorCellHealth } from "./GeneratorTiers";
import { LIGHT_KIND, MAT, SUB, type Door, type PixelWorld, type RoomLight } from "./PixelWorld";

/**
 * INFILTRATE mode terrain: one long corridor the squad walks along, generated
 * a few slices at a time just ahead of the lead soldier, with a wall of Blight
 * growing in from the side they came from.
 *
 * Landscape screens run the corridor along +x (a side-scroller); portrait
 * screens run it along +y (a down-scroller). "a" is the cell coordinate along
 * the corridor, "c" the coordinate across it.
 *
 * The world grid is finite (672 cells), so once the squad is deep enough the
 * whole strip is shifted back (`rebase`) and generation continues seamlessly:
 * terrain keys off the total distance walked, not the grid position.
 */
export type InfiltrateAxis = "x" | "y";

export const INFILTRATE = {
  /** Corridor width (cells across) is picked per screen within this range. */
  minBandCells: 28,
  maxBandCells: 60,
  /** Zoom the corridor width is sized for (CSS px per world unit). */
  targetZoom: 2,
  /** Where the squad lands, cells from the back edge of the strip. */
  startCell: 22,
  /** Open landing pocket length (cells) at the very start of a run. */
  landingCells: 12,
  /** Initial Blight wall depth (cells) at the back edge. */
  initialBlight: 3,
  /** Cells generated ahead of the lead soldier. */
  genAhead: 110,
  /** Slices generated per frame at most (keeps streaming cheap). */
  slicesPerStep: 6,
  /** Lead soldier this far along the grid shifts the strip back... */
  rebaseAt: 500,
  /** ...by this many cells. */
  rebaseShift: 380,
  /** Area one (tier 1) runs this many cells from the very start... */
  firstAreaCells: 1000,
  /** ...then every later tier lasts this many cells. */
  tierLength: 1000,
  maxTier: 11,
  /** Dark matte lab lighting for the streamed corridor. */
  ambientRgb: [64, 59, 61] as const,
  /** Crystal seam odds per solid cell. */
  crystalChance: 0.012,
  blight: {
    /** Wall speed (cells per second) when it wakes up. */
    baseSpeed: 0.35,
    /** Extra speed per second of run time after the grace period. */
    rampPerSecond: 0.006,
    /** Wall farther behind the squad than this starts to catch up. */
    catchUpGap: 22,
    /** Catch-up adds one cell/s per this many cells of extra gap. */
    catchUpPer: 10,
    /** Blight cell health as a share of the tier's block health. */
    hpMult: 0.4,
    /** How far behind the front holes shot in the wall are refilled first. */
    refillWindow: 6,
  },
} as const;

/** Terrain tier at a total walked distance (cells), with dithered borders. */
export function infiltrateTier(distance: number, c: number, seed: number): number {
  const jitter = (valueNoise(distance, c, 9, seed + 21) - 0.5) * 26;
  const d = Math.max(0, distance + jitter);
  let tier = d < INFILTRATE.firstAreaCells ? 1 : 2 + Math.floor((d - INFILTRATE.firstAreaCells) / INFILTRATE.tierLength);
  // Rare veins of the next tier break up long stretches of one material.
  if (valueNoise(distance, c, 15, seed + 33) > 0.82) tier++;
  return Math.max(1, Math.min(INFILTRATE.maxTier, tier));
}

/** Corridor width that fits a screen's cross-axis size at the target zoom. */
export function bandCellsFor(viewCross: number, cellSize: number): number {
  const ideal = Math.round(viewCross / (cellSize * INFILTRATE.targetZoom));
  return Math.max(INFILTRATE.minBandCells, Math.min(INFILTRATE.maxBandCells, ideal));
}

export class InfiltrateWorld {
  readonly axis: InfiltrateAxis;
  /** Cells along the corridor (the grid's length on the axis). */
  readonly length: number;
  /** Inclusive cross-axis bounds of the playable corridor. */
  readonly c0: number;
  readonly c1: number;
  readonly band: number;
  /** Next slice (along-axis cell) to generate. */
  genFront = 0;
  /** Cells the strip has been shifted back so far (distance = a + offset). */
  offset = 0;
  /** Blight front per cross line: cells with a < front[c] have been grown. */
  readonly front: Int32Array;
  /** Cells grown by the wall (its kills drop less loot, see Game.onImpact). */
  readonly grownMask: Uint8Array;
  private growAcc = 0;
  private rngState: number;
  private plannedSection = -1;
  private plan?: InfiltrateLabSection;
  private readonly streamedDoors = new Map<number, Door>();
  leadDistance: number = INFILTRATE.startCell;
  /** Walked distance (cells) the squad lands at: the last opened cache, or the start. */
  readonly spawnDistance: number;

  constructor(private readonly world: PixelWorld, axis: InfiltrateAxis, band: number, readonly seed = INFILTRATE_WORLD_SEED,
    private readonly claims: readonly string[] = [],
    private readonly destroyedGenerators: Readonly<Record<string, boolean>> = {},
    spawnDistance = 0,
  ) {
    this.spawnDistance = Math.max(INFILTRATE.startCell, Math.round(spawnDistance));
    this.axis = axis;
    this.length = axis === "x" ? world.width : world.height;
    const cross = axis === "x" ? world.height : world.width;
    this.band = Math.max(8, Math.min(cross - 8, band));
    this.c0 = Math.floor((cross - this.band) / 2);
    this.c1 = this.c0 + this.band - 1;
    this.front = new Int32Array(cross);
    this.grownMask = new Uint8Array(world.width * world.height);
    this.rngState = (seed ^ 0x9e3779b9) >>> 0 || 1;
  }

  /** Cell index of along/cross coordinates. */
  idx(a: number, c: number): number {
    return this.axis === "x" ? c * this.world.width + a : a * this.world.width + c;
  }

  /** Cell x of along/cross coordinates. */
  cx(a: number, c: number): number { return this.axis === "x" ? a : c; }
  cy(a: number, c: number): number { return this.axis === "x" ? c : a; }
  /** Along-axis cell of a cell (cx, cy). */
  alongOf(cx: number, cy: number): number { return this.axis === "x" ? cx : cy; }
  crossOf(cx: number, cy: number): number { return this.axis === "x" ? cy : cx; }

  /** World-unit position along the axis of point (x, y). */
  along(x: number, y: number): number { return this.axis === "x" ? x : y; }

  /** Center of the corridor across, in world units. */
  get crossCenter(): number { return ((this.c0 + this.c1 + 1) / 2) * this.world.cellSize; }

  /** Total distance walked (cells) at along-axis cell `a`. */
  distanceAt(a: number): number { return a + this.offset; }

  /** Mean Blight front (cells along the axis). */
  meanFront(): number {
    let sum = 0;
    for (let c = this.c0; c <= this.c1; c++) sum += this.front[c];
    return sum / this.band;
  }

  /** Furthest Blight front cell. */
  maxFront(): number {
    let m = 0;
    for (let c = this.c0; c <= this.c1; c++) m = Math.max(m, this.front[c]);
    return m;
  }

  /**
   * Wipe the world and lay down the corridor: walls outside the band, the
   * landing pocket, the first terrain slices and the Blight wall's first rows.
   */
  reset(): void {
    const w = this.world;
    w.clearFractionalDamage();
    w.startingTube = null;
    w.health.fill(0); w.tint.fill(0); w.wall.fill(0); w.decor.fill(0); w.coreId.fill(0);
    w.blight.fill(0); w.glassCracked.fill(0); w.mat.fill(0); w.armored.fill(0); w.doorId.fill(0);
    w.subHealth.fill(0); w.subTint.fill(0); w.subKind.fill(0);
    w.doors = []; w.upgradeSpots = []; w.roomLights = []; w.blightCores = []; w.sentrySpots = []; w.specimenSpots = [];
    w.labLayout = { seed: this.seed, rooms: [], corridors: [] };
    w.tierBase = 0;
    w.keycardTier = 0;
    w.tierMap = new Uint8Array(w.width * w.height);
    w.ambientRgb = INFILTRATE.ambientRgb;
    this.grownMask.fill(0);
    // Landing at a cache: the strip starts that far along, the squad still on grid cell startCell.
    this.offset = this.spawnDistance - INFILTRATE.startCell;
    this.genFront = 0;
    this.plannedSection = -1;
    this.plan = undefined;
    this.streamedDoors.clear();
    this.leadDistance = this.spawnDistance;
    this.rngState = (this.seed ^ 0x9e3779b9) >>> 0 || 1;
    this.growAcc = 0;
    this.front.fill(0);
    // Permanent walls outside the corridor: 3 layers, then void.
    w.boundaryRevision++;
    w.boundaryStone = false;
    w.boundaryThickness = 3;
    const cross = this.axis === "x" ? w.height : w.width;
    for (let c = 0; c < cross; c++) {
      const dist = c < this.c0 ? this.c0 - c : c > this.c1 ? c - this.c1 : 0;
      const layer = dist === 0 ? 0 : dist <= 3 ? dist : BOUNDARY_VOID;
      for (let a = 0; a < this.length; a++) {
        const i = this.idx(a, c);
        w.boundary[i] = layer;
        if (layer) w.health[i] = 65535;
      }
    }
    // The landing room is where the squad starts (keeps camera reset sane).
    const mid = Math.floor((this.c0 + this.c1) / 2);
    w.originX = this.cx(INFILTRATE.startCell, mid);
    w.originY = this.cy(INFILTRATE.startCell, mid);
    w.setStartRoom(w.originX, w.originY);
    this.generateUpTo(INFILTRATE.startCell + INFILTRATE.genAhead, Infinity, false);
    for (let c = this.c0; c <= this.c1; c++) {
      for (let a = 0; a < INFILTRATE.initialBlight; a++) this.fillBlight(a, c, false);
      this.front[c] = INFILTRATE.initialBlight;
    }
  }

  /** Generate slices ahead of `leadA` (along-axis cell). Returns slices made. */
  ensureAhead(leadA: number, onCell?: (cx: number, cy: number) => void): number {
    this.leadDistance = Math.max(this.leadDistance, this.distanceAt(Math.floor(leadA)));
    return this.generateUpTo(Math.floor(leadA) + INFILTRATE.genAhead, INFILTRATE.slicesPerStep, true, onCell);
  }

  private generateUpTo(target: number, budget: number, notify: boolean, onCell?: (cx: number, cy: number) => void): number {
    const end = Math.min(this.length - 2, target);
    let made = 0;
    while (this.genFront <= end && made < budget) {
      this.generateSlice(this.genFront, notify, onCell);
      this.genFront++;
      made++;
    }
    return made;
  }

  /** Fill one cross-axis line of fresh terrain at along-axis cell `a`. */
  generateSlice(a: number, notify = false, onCell?: (cx: number, cy: number) => void): void {
    const w = this.world;
    const d = this.distanceAt(a);
    const section = Math.floor(d / SECTION);
    if (!this.plan || section !== this.plannedSection) {
      this.plan = buildInfiltrateLab(section, this.band, w.cellSize, this.seed);
      this.plannedSection = section;
      this.streamedDoors.clear();
    }
    const source = this.plan.world;
    const col = d - section * SECTION;
    const collapse = collapseStrength(d, this.seed);
    for (let c = this.c0; c <= this.c1; c++) {
      const row = c - this.c0;
      const from = row * SECTION + col;
      const i = this.idx(a, c);
      const tier = infiltrateTier(d, row, this.seed);
      w.tierMap![i] = tier;
      const protectedLane = this.plan.passage[from] !== 0;
      const wasSolid = source.health[from] > 0;
      const damaged = collapse > 0 && hash2(d, row, this.seed + 89) < collapse;
      const solid = collapse > 0 && !protectedLane ? collapsedCell(d, row, collapse, wasSolid, this.seed) : wasSolid;
      let material = wasSolid === solid ? source.mat[from] : MAT.none;
      if (material === MAT.door && damaged && hash2(d, row, this.seed + 79) < 0.66) material = MAT.none;
      if (solid && !protectedLane && material === MAT.none && hash2(d, row, this.seed + 3) < INFILTRATE.crystalChance) material = MAT.crystal;
      const grain = hash2(d, row, this.seed + 101);
      w.tint[i] = Math.floor((valueNoise(d, row, 23, this.seed + 2) * 0.85 + grain * 0.15) * 255);
      w.wall[i] = solid && material !== MAT.crystal ? source.wall[from] : 0;
      w.decor[i] = damaged && !protectedLane && !(solid && material !== MAT.none)
        ? solid ? DECOR.grimeWall : source.mat[from] === MAT.door ? DECOR.doorSeam : DECOR.crack
        : source.decor[from];
      w.blight[i] = this.grownMask[i] = w.coreId[i] = w.glassCracked[i] = 0;
      w.mat[i] = material;
      w.armored[i] = Number(tier >= 2 && w.wall[i] > 0 && col > 5 && col < SECTION - 6 &&
        !damaged && hash2(section * 9 + Math.floor(col / 4), Math.floor(row / 4), this.seed + 61) < 0.16);
      w.doorId[i] = 0;
      const cx = this.cx(a, c), cy = this.cy(a, c);
      if (material === MAT.door && source.doorId[from]) {
        const template = source.doors[source.doorId[from] - 1];
        this.streamDoor(template, a, c, i, template.access ? template.tier : Math.min(4, tier));
      }
      w.health[i] = solid ? w.maxHealthAt(cx, cy) : 0;
      for (let sy = 0; sy < 2; sy++) for (let sx = 0; sx < 2; sx++) {
        const sub = (cy * 2 + sy) * w.subWidth + cx * 2 + sx;
        const original = (row * 2 + (this.axis === "x" ? sy : sx)) * source.subWidth + col * 2 + (this.axis === "x" ? sx : sy);
        const rubble = !protectedLane && damaged && !solid &&
          hash2(d * 2 + (this.axis === "x" ? sx : sy), row * 2 + (this.axis === "x" ? sy : sx), this.seed + 66) < 0.37;
        const kind = rubble ? SUB.rubble : source.subKind[original];
        w.subKind[sub] = kind;
        w.subTint[sub] = rubble ? w.tint[i] : source.subTint[original];
        w.subHealth[sub] = !solid && (rubble || source.subHealth[original] > 0) ? w.maxSubHealthAt(cx * 2 + sx, cy * 2 + sy) : 0;
      }
      if (notify) onCell?.(cx, cy);
    }
    if (col === SECTION - 1) this.installSection(section, a - col, notify);
  }

  private streamDoor(template: Door, a: number, c: number, index: number, tier: number): void {
    const x = this.cx(a, c), y = this.cy(a, c);
    let door = this.streamedDoors.get(template.id);
    if (!door) {
      door = { id: this.world.doors.length + 1, tier, cells: [], open: false, x0: x, x1: x, y0: y, y1: y, access: template.access };
      this.streamedDoors.set(template.id, door);
      this.world.doors.push(door);
    }
    door.cells.push(index);
    door.x0 = Math.min(door.x0, x); door.x1 = Math.max(door.x1, x);
    door.y0 = Math.min(door.y0, y); door.y1 = Math.max(door.y1, y);
    this.world.doorId[index] = door.id;
  }

  private installSection(section: number, base: number, notify: boolean): void {
    const { world: source, milestoneCross } = this.plan!;
    const w = this.world, cs = w.cellSize;
    const x = (a: number, c: number) => this.cx(base + a, this.c0 + c);
    const y = (a: number, c: number) => this.cy(base + a, this.c0 + c);
    const transpose: Record<NonNullable<RoomLight["wallFace"]>, RoomLight["wallFace"]> =
      { north: "west", south: "east", west: "north", east: "south" };
    const addLight = (l: RoomLight): void => {
      // A run that lands mid-section has no grid behind its first slice.
      if (base + Math.min(l.x0, l.x1, l.cx0, l.cx1) < 0) return;
      if (w.decor[y(l.x0, l.y0) * w.width + x(l.x0, l.y0)] !== DECOR.lightPanel) return;
      w.roomLights.push({ ...l, x0: x(l.x0, l.y0), x1: x(l.x1, l.y1), y0: y(l.x0, l.y0), y1: y(l.x1, l.y1),
        cx0: x(l.cx0, l.cy0), cx1: x(l.cx1, l.cy1), cy0: y(l.cx0, l.cy0), cy1: y(l.cx1, l.cy1),
        wallFace: this.axis === "y" && l.wallFace ? transpose[l.wallFace] : l.wallFace });
    };
    for (const l of source.roomLights) {
      if (l.kind !== LIGHT_KIND.wash && l.kind !== LIGHT_KIND.blight) addLight(l);
    }
    for (const spot of source.sentrySpots) {
      if (base + Math.min(spot.rx0, spot.rx1, spot.x / cs) < 0) continue;
      w.sentrySpots.push({ ...spot, x: x(spot.x / cs, spot.y / cs) * cs, y: y(spot.x / cs, spot.y / cs) * cs,
        rx0: x(spot.rx0, spot.ry0), rx1: x(spot.rx1, spot.ry1), ry0: y(spot.rx0, spot.ry0), ry1: y(spot.rx1, spot.ry1) });
    }
    const milestone = infiltrateMilestoneAt(section);
    if (!milestone) return;
    const m = milestone.distance - section * SECTION;
    const middle = Math.floor(this.band / 2);
    addLight({ kind: LIGHT_KIND.dim, x0: 42, x1: 42, y0: middle, y1: middle,
      cx0: 38, cx1: 55, cy0: 2, cy1: this.band - 3, phase: 0 });
    if (this.claims.includes(milestone.id)) return;
    w.upgradeSpots.push({ id: milestone.id, cx: x(m, milestoneCross), cy: y(m, milestoneCross), sector: -1 });
    if (this.destroyedGenerators[milestoneGeneratorKey(milestone.id)]) return;
    const ca = m + 4, cc = Math.max(3, Math.floor(this.band * 0.29));
    const cx = x(ca, cc), cy = y(ca, cc);
    const id = w.blightCores.length + 1, i = cy * w.width + cx;
    w.blightCores.push({ id, roomId: section, milestone: milestone.id, cx, cy, zone: w.zoneAt(cx, cy),
      level: w.fillTierAt(cx, cy), cells: [i], alive: true, size: 1 });
    w.coreId[i] = id;
    w.blight[i] = 1;
    w.decor[i] = DECOR.blightCoreHeart;
    w.health[i] = generatorCellHealth(w.fillTierAt(cx, cy));
    if (notify) w.notifyCell(cx, cy);
  }

  /** Health of a Blight cell grown at (a, c). */
  blightHealth(a: number, c: number): number {
    const tier = this.world.tierMap?.[this.idx(a, c)] || infiltrateTier(this.distanceAt(a), c, this.seed);
    return Math.max(1, Math.round(tierHealth(tier) * INFILTRATE.blight.hpMult));
  }

  private fillBlight(a: number, c: number, notify: boolean): void {
    const w = this.world;
    const cx = this.cx(a, c), cy = this.cy(a, c);
    const i = this.idx(a, c);
    this.grownMask[i] = 1;
    const core = w.blightCores[w.coreId[i] - 1];
    if (core) { core.alive = false; w.coreId[i] = 0; }
    w.setCell(cx, cy, this.blightHealth(a, c), "grown", !notify);
    if (!notify) { w.blight[i] = 1; w.mat[i] = MAT.none; }
  }

  private rand(): number {
    let x = this.rngState;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.rngState = x >>> 0;
    return this.rngState / 4294967296;
  }

  /** Current wall speed (cells/s) for a run time, upgrades and squad lead. */
  wallSpeed(runTime: number, grace: number, rateMult: number, leadA: number): number {
    if (runTime < grace) return 0;
    const b = INFILTRATE.blight;
    let v = (b.baseSpeed + b.rampPerSecond * (runTime - grace)) * rateMult;
    const gap = leadA - this.meanFront();
    if (gap > b.catchUpGap) v += (gap - b.catchUpGap) / b.catchUpPer;
    return v;
  }

  /**
   * Grow the Blight wall by `speed` cells/s on average across the corridor.
   * Holes shot just behind the front refill first, so firing on the wall
   * holds it back. `onGrow` sees every cell that turned to Blight.
   */
  grow(dt: number, speed: number, onGrow?: (cx: number, cy: number) => void): number {
    if (speed <= 0) return 0;
    this.growAcc += speed * this.band * dt;
    let grown = 0;
    let guard = 0;
    while (this.growAcc >= 1 && guard++ < 4096) {
      this.growAcc -= 1;
      if (this.growOne(onGrow)) grown++;
    }
    return grown;
  }

  private growOne(onGrow?: (cx: number, cy: number) => void): boolean {
    // The laggier of two random lines: the front stays ragged but cohesive.
    const c1 = this.c0 + Math.floor(this.rand() * this.band);
    const c2 = this.c0 + Math.floor(this.rand() * this.band);
    const c = this.front[c1] <= this.front[c2] ? c1 : c2;
    const w = this.world;
    const f = this.front[c];
    for (let a = Math.max(0, f - INFILTRATE.blight.refillWindow); a <= f; a++) {
      if (a >= this.length - 1) return false;
      const i = this.idx(a, c);
      if (w.health[i] > 0 && this.grownMask[i]) continue;
      this.fillBlight(a, c, true);
      if (a === f) this.front[c] = f + 1;
      onGrow?.(this.cx(a, c), this.cy(a, c));
      return true;
    }
    return false;
  }

  /**
   * Shift the whole strip back by `shift` cells along the axis so the squad
   * can keep walking on a finite grid. Entities must be moved by the caller
   * (`shift * cellSize` world units).
   */
  rebase(shift: number): void {
    const w = this.world;
    shift = Math.max(1, Math.min(this.length - 1, Math.floor(shift)));
    const W = w.width, H = w.height;
    const cellArrays = [w.health, w.tint, w.wall, w.decor, w.coreId, w.blight, w.mat, w.armored, w.glassCracked, w.doorId, w.tierMap!, this.grownMask];
    for (const arr of cellArrays) shiftGrid(arr, W, H, shift, this.axis);
    for (const arr of [w.subHealth, w.subTint, w.subKind]) shiftGrid(arr, W * 2, H * 2, shift * 2, this.axis);
    // Freed cells at the far end: empty inside the corridor, walls outside.
    for (let a = this.length - shift; a < this.length; a++) {
      for (let c = 0; c < (this.axis === "x" ? H : W); c++) {
        const i = this.idx(a, c);
        w.health[i] = w.boundary[i] ? 65535 : 0;
      }
    }
    this.shiftFeatures(shift);
    w.clearFractionalDamage();
    for (let c = 0; c < this.front.length; c++) this.front[c] = Math.max(0, this.front[c] - shift);
    this.genFront = Math.max(0, this.genFront - shift);
    this.offset += shift;
    w.originX = this.axis === "x" ? w.originX - shift : w.originX;
    w.originY = this.axis === "y" ? w.originY - shift : w.originY;
  }
  private shiftFeatures(shift: number): void {
    const w = this.world, cs = w.cellSize, W = w.width;
    const dx = this.axis === "x" ? shift : 0, dy = this.axis === "y" ? shift : 0;
    const index = (i: number) => {
      const x = i % W - dx, y = Math.floor(i / W) - dy;
      return w.inBounds(x, y) ? y * W + x : -1;
    };
    w.doors = w.doors.filter((door) => {
      const cells = door.cells.map(index).filter((i) => i >= 0);
      door.cells = cells;
      door.x0 -= dx; door.x1 -= dx; door.y0 -= dy; door.y1 -= dy;
      return cells.length > 0;
    });
    w.doors.forEach((door, i) => {
      door.id = i + 1;
      for (const cell of door.cells) w.doorId[cell] = door.id;
    });
    w.blightCores = w.blightCores.filter((core) => {
      core.cells = core.cells.map(index).filter((i) => i >= 0);
      core.cx -= dx; core.cy -= dy;
      if (!core.alive) for (const cell of core.cells) w.coreId[cell] = 0;
      return core.alive && core.cells.length > 0;
    });
    w.blightCores.forEach((core, i) => {
      core.id = i + 1;
      for (const cell of core.cells) w.coreId[cell] = core.id;
    });
    w.roomLights = w.roomLights.filter((light) => {
      light.x0 -= dx; light.x1 -= dx; light.y0 -= dy; light.y1 -= dy;
      light.cx0 -= dx; light.cx1 -= dx; light.cy0 -= dy; light.cy1 -= dy;
      return light.x0 >= 0 && light.y0 >= 0;
    });
    w.sentrySpots = w.sentrySpots.filter((spot) => {
      spot.x -= dx * cs; spot.y -= dy * cs;
      spot.rx0 -= dx; spot.rx1 -= dx; spot.ry0 -= dy; spot.ry1 -= dy;
      return spot.x >= 0 && spot.y >= 0;
    });
    w.upgradeSpots = w.upgradeSpots.filter((spot) => {
      spot.cx -= dx; spot.cy -= dy;
      return spot.cx >= 0 && spot.cy >= 0;
    });
  }

}

export const milestoneGeneratorKey = (id: string): string => `infiltrate-vault:${id}`;

/** Move a row-major grid back by `shift` cells along x or y, zero-filling the tail. */
export function shiftGrid(arr: Uint8Array | Uint16Array | Uint32Array, W: number, H: number, shift: number, axis: InfiltrateAxis): void {
  if (axis === "y") {
    arr.copyWithin(0, shift * W, W * H);
    arr.fill(0, (H - shift) * W);
    return;
  }
  for (let y = 0; y < H; y++) {
    const row = y * W;
    arr.copyWithin(row, row + shift, row + W);
    arr.fill(0, row + W - shift, row + W);
  }
}
