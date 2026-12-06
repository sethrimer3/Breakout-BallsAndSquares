import { tierHealth } from "../config";
import { hash2, valueNoise } from "../core/math";
import { BOUNDARY_VOID } from "./MapBoundary";
import { MAT, type PixelWorld } from "./PixelWorld";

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
  startCell: 14,
  /** Open landing pocket length (cells) at the very start of a run. */
  landingCells: 10,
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
  /** Cells walked per terrain tier (tier 1 for the first stretch). */
  tierLength: 170,
  maxTier: 11,
  /** Ambient light: a touch brighter than the lab so streaming terrain reads. */
  ambientRgb: [92, 86, 90] as const,
  /** Value-noise cave threshold: below this a cell is open. */
  caveThreshold: 0.36,
  /** Crystal seam odds per solid cell. */
  crystalChance: 0.012,
  blight: {
    /** Wall speed (cells per second) when it wakes up. */
    baseSpeed: 0.55,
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
  let tier = 1 + Math.floor(Math.max(0, distance + jitter) / INFILTRATE.tierLength);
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

  constructor(private readonly world: PixelWorld, axis: InfiltrateAxis, band: number, readonly seed = 0x51f7) {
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
    this.offset = 0;
    this.genFront = 0;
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
    const tierMap = w.tierMap!;
    const d = this.distanceAt(a);
    const seed = this.seed;
    const landing = d >= INFILTRATE.startCell - INFILTRATE.landingCells / 2 && d < INFILTRATE.startCell + INFILTRATE.landingCells / 2;
    const midC = (this.c0 + this.c1) / 2;
    for (let c = this.c0; c <= this.c1; c++) {
      const i = this.idx(a, c);
      const tier = infiltrateTier(d, c, seed);
      tierMap[i] = tier;
      w.mat[i] = MAT.none;
      w.blight[i] = 0;
      this.grownMask[i] = 0;
      // Caves: fine noise over coarse noise, with occasional big chambers.
      const n = valueNoise(d, c, 11, seed) * 0.65 + valueNoise(d, c, 4, seed + 5) * 0.35;
      const chamber = valueNoise(d, c, 38, seed + 9) > 0.7 ? 0.16 : 0;
      const grain = hash2(d, c, seed + 101);
      w.tint[i] = Math.min(255, Math.floor((valueNoise(d, c, 23, seed + 2) * 0.85 + grain * 0.15) * 256));
      let open = n < INFILTRATE.caveThreshold + chamber;
      if (landing && Math.abs(c - midC) < this.band * 0.42) open = true;
      if (open) {
        w.health[i] = 0;
      } else {
        if (n > 0.5 && hash2(d, c, seed + 3) < INFILTRATE.crystalChance) {
          w.mat[i] = MAT.crystal;
          w.wall[i] = 0;
        }
        w.health[i] = tierHealth(tier);
      }
      const sx = this.cx(a, c) * 2, sy = this.cy(a, c) * 2, sw = w.subWidth;
      w.subHealth[sy * sw + sx] = 0; w.subHealth[sy * sw + sx + 1] = 0;
      w.subHealth[(sy + 1) * sw + sx] = 0; w.subHealth[(sy + 1) * sw + sx + 1] = 0;
      if (notify) onCell?.(this.cx(a, c), this.cy(a, c));
    }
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
      if (w.health[i] > 0 && w.blight[i]) continue;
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
    w.clearFractionalDamage();
    for (let c = 0; c < this.front.length; c++) this.front[c] = Math.max(0, this.front[c] - shift);
    this.genFront = Math.max(0, this.genFront - shift);
    this.offset += shift;
    w.originX = this.axis === "x" ? w.originX - shift : w.originX;
    w.originY = this.axis === "y" ? w.originY - shift : w.originY;
  }
}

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
