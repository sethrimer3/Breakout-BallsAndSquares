import { hash2 } from "../core/math";
import { DECOR } from "../world/LabDetails";
import type { PixelWorld } from "../world/PixelWorld";

/**
 * The floors' two materials, drawn in floor texels (`TEX` a cell), with a
 * colour for the floor canvas and a height for the floor relief that agree:
 *
 * - Metal: the lab's smooth steel deck plates, 16 texels (four cells) a side
 *   on the world grid, each with a dark seam on its top and left edge, a
 *   bevel catching the light on one side and falling away on the other, a
 *   rivet near each corner and faint brushing. Wear (0 spotless .. 1 run
 *   down) darkens the steel and spreads grime and rust, so pristine rooms,
 *   worn halls and decayed wings read as the same deck in different states.
 * - Stone: coursed flagstones under everything, like the Tower Defense
 *   library's dressed stone: bricks 16 × 8 texels in half-offset courses,
 *   each its own shade, rising from the mortar to a flat face. Dug-out rock,
 *   wall footings and torn-up deck plates all show it, so the lab's plating
 *   reads as laid over one stone floor and the two meet without seams.
 *
 * Plates and bricks share the 16-texel grid, so a missing plate exposes
 * exactly four bricks across, and both height patterns repeat every
 * `HEIGHT_PERIOD` texels for the relief's seamless tiles.
 */

/** Floor material per cell (also the relief's tile index). */
export const FLOOR_MAT = { none: 0, metal: 1, stone: 2, plain: 3 } as const;
export type FloorMat = (typeof FLOOR_MAT)[keyof typeof FLOOR_MAT];

/** Deck plate edge, in texels. */
export const PLATE = 16;
/** Flagstone width and course height, in texels. */
export const BRICK_W = 16;
export const COURSE = 8;
/** Every floor height pattern repeats over this many texels (power of two). */
export const HEIGHT_PERIOD = 128;

/** What a cell's decor lays over the floor: metal deck, bare stone, or something flat of its own. */
export function floorMaterialOf(decor: number): FloorMat {
  switch (decor) {
    case DECOR.none:
    case DECOR.cleanWall:
    case DECOR.cleanWallSeam:
    case DECOR.grimeWall:
    case DECOR.fleshWall:
    case DECOR.missingTile:
      return FLOOR_MAT.stone;
    case DECOR.floor:
    case DECOR.floorLine:
    case DECOR.guideLine:
    case DECOR.blightStain:
    case DECOR.hazardYellow:
    case DECOR.hazardBlack:
    case DECOR.scorch:
    case DECOR.blightFloor:
    case DECOR.blightVein:
    case DECOR.cleanFloor:
    case DECOR.cleanSeam:
    case DECOR.grime:
    case DECOR.crack:
    case DECOR.trim:
      return FLOOR_MAT.metal;
    default:
      return FLOOR_MAT.plain;
  }
}

/** How run down a decor says its spot is (0 spotless .. 1 decayed), or -1 for no say. */
export function decorWear(decor: number): number {
  switch (decor) {
    case DECOR.cleanFloor:
    case DECOR.cleanSeam:
    case DECOR.trim:
      return 0;
    case DECOR.floor:
    case DECOR.floorLine:
    case DECOR.hazardYellow:
    case DECOR.hazardBlack:
      return 0.45;
    case DECOR.grime:
    case DECOR.crack:
    case DECOR.missingTile:
    case DECOR.blightStain:
    case DECOR.scorch:
    case DECOR.blightFloor:
    case DECOR.blightVein:
      return 1;
    default:
      return -1;
  }
}

/** Cells over which a floor's wear blends into its neighbours'. */
const WEAR_BLUR = 3;

/** A block of `floorWear` values: `width` × `height` cells from (x0, y0). */
export interface WearBlock { x0: number; y0: number; width: number; height: number; data: Float32Array }

/**
 * How run down each cell's floor is (0 spotless .. 1 decayed) over cells
 * (x0..x1, y0..y1): what each decor says, averaged over `WEAR_BLUR` cells
 * around it, so a pristine room's deck dirties gradually into a worn
 * hallway rather than at the doorway. Cells whose decor says nothing (open
 * rock, machines) borrow their neighbours' wear, and alone count as worn.
 * Worked out from the decor each time, so streamed or regrown floors are
 * never stale.
 */
export function floorWear(world: Pick<PixelWorld, "width" | "height" | "decor">, x0: number, y0: number, x1: number, y1: number): WearBlock {
  const W = world.width, H = world.height, r = WEAR_BLUR;
  x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(W - 1, x1); y1 = Math.min(H - 1, y1);
  // Read `r` cells past the block so its edges average like its middle.
  const ex0 = Math.max(0, x0 - r), ey0 = Math.max(0, y0 - r);
  const ex1 = Math.min(W - 1, x1 + r), ey1 = Math.min(H - 1, y1 + r);
  const ew = ex1 - ex0 + 1, eh = ey1 - ey0 + 1;
  // Running sums along rows, then down columns, of wear and of how many cells had a say.
  const rowSum = new Float32Array(ew * eh), rowWeight = new Float32Array(ew * eh);
  const decor = world.decor;
  for (let y = 0; y < eh; y++) {
    const src = (y + ey0) * W + ex0, out = y * ew;
    let s = 0, n = 0;
    for (let x = 0; x <= Math.min(r, ew - 1); x++) { const v = WEAR_LUT[decor[src + x]]; if (v >= 0) { s += v; n++; } }
    for (let x = 0; x < ew; x++) {
      rowSum[out + x] = s; rowWeight[out + x] = n;
      if (x + r + 1 < ew) { const v = WEAR_LUT[decor[src + x + r + 1]]; if (v >= 0) { s += v; n++; } }
      if (x - r >= 0) { const v = WEAR_LUT[decor[src + x - r]]; if (v >= 0) { s -= v; n--; } }
    }
  }
  const width = x1 - x0 + 1, height = y1 - y0 + 1;
  const data = new Float32Array(width * height);
  for (let x = 0; x < width; x++) {
    const col = x + x0 - ex0;
    let s = 0, n = 0;
    const top = y0 - ey0;
    for (let y = Math.max(0, top - r); y <= Math.min(eh - 1, top + r); y++) { s += rowSum[y * ew + col]; n += rowWeight[y * ew + col]; }
    for (let y = 0; y < height; y++) {
      data[y * width + x] = n > 0 ? s / n : 0.45;
      const add = top + y + r + 1, drop = top + y - r;
      if (add < eh) { s += rowSum[add * ew + col]; n += rowWeight[add * ew + col]; }
      if (drop >= 0) { s -= rowSum[drop * ew + col]; n -= rowWeight[drop * ew + col]; }
    }
  }
  return { x0, y0, width, height, data };
}

/** `decorWear` for every decor value, for the hot loops. */
const WEAR_LUT = (() => {
  const lut = new Float32Array(256);
  for (let d = 0; d < 256; d++) lut[d] = decorWear(d);
  return lut;
})();

/** Whether the deck plate at plate coordinates (px, py) has been torn up, at wear `wear`. */
export function plateMissing(px: number, py: number, wear: number, seed: number): boolean {
  return wear > 0.6 && hash2(px, py, seed + 977) < (wear - 0.6) * 0.45;
}

const mod = (v: number, m: number): number => ((v % m) + m) % m;

/** Rivets: texel offsets inside a plate (and the shadow texel each casts). */
const RIVET_AT = 3;

/** Height of the metal deck at texel (gx, gy): 1 on a plate, 0 in a seam. Repeats every `HEIGHT_PERIOD`. */
export function metalHeight(gx: number, gy: number): number {
  const lx = mod(gx, PLATE), ly = mod(gy, PLATE);
  if (lx === 0 || ly === 0) return 0;
  const edge = Math.min(lx - 1, ly - 1, PLATE - 1 - lx, PLATE - 1 - ly);
  let h = edge === 0 ? 0.55 : 1;
  const rx = lx === RIVET_AT || lx === PLATE - RIVET_AT, ry = ly === RIVET_AT || ly === PLATE - RIVET_AT;
  if (rx && ry) h += 0.45;
  // Faint dents: smooth, and seamless over the period.
  const px = mod(gx, HEIGHT_PERIOD), py = mod(gy, HEIGHT_PERIOD);
  h += 0.08 * (tiledNoise(px, py, 16, 41) - 0.5);
  return h;
}

/** Height of the flagstones at texel (gx, gy): 0 in the mortar, up to about 1 across a face. Repeats every `HEIGHT_PERIOD`. */
export function stoneHeight(gx: number, gy: number): number {
  const course = Math.floor(gy / COURSE);
  const off = mod(course, 2) ? BRICK_W / 2 : 0;
  const lx = mod(gx + off, BRICK_W), ly = mod(gy, COURSE);
  const edge = Math.min(lx, BRICK_W - 1 - lx, ly, COURSE - 1 - ly);
  if (edge === 0) return 0;
  const bx = Math.floor((gx + off) / BRICK_W);
  // Each stone sits a little proud or sunk, and its face is rough.
  const tilt = 0.85 + 0.2 * hash2(mod(bx, HEIGHT_PERIOD / BRICK_W), mod(course, HEIGHT_PERIOD / COURSE), 51);
  const grit = 0.88 + 0.12 * hash2(mod(gx, HEIGHT_PERIOD), mod(gy, HEIGHT_PERIOD), 52);
  return Math.min(1, edge / 2.2) * tilt * grit;
}

/** Smooth value noise over a `HEIGHT_PERIOD` tile with `cells` lattice cells a side. */
function tiledNoise(x: number, y: number, cells: number, seed: number): number {
  const step = HEIGHT_PERIOD / cells;
  const fx = x / step, fy = y / step;
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const tx = fx - x0, ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
  const a = hash2(mod(x0, cells), mod(y0, cells), seed), b = hash2(mod(x0 + 1, cells), mod(y0, cells), seed);
  const c = hash2(mod(x0, cells), mod(y0 + 1, cells), seed), d = hash2(mod(x0 + 1, cells), mod(y0 + 1, cells), seed);
  const top = a + (b - a) * sx;
  return top + (c + (d - c) * sx - top) * sy;
}

type RGB = [number, number, number];

const STEEL_CLEAN: RGB = [104, 108, 114];
const STEEL_WORN: RGB = [64, 65, 67];
const GRIME: RGB = [38, 35, 31];
const RUST: RGB = [104, 62, 36];
const SEAM: RGB = [26, 27, 30];

/**
 * Colour of the metal deck at texel (gx, gy) with wear `wear`, into `out`.
 * `seed` varies the grime and rust between worlds.
 */
export function metalColor(gx: number, gy: number, wear: number, seed: number, out: RGB): RGB {
  const v = plateShade(gx, gy);
  if (v === 0) {
    out[0] = SEAM[0]; out[1] = SEAM[1]; out[2] = SEAM[2];
    return out;
  }
  const k = Math.min(1, wear * 1.1);
  out[0] = (STEEL_CLEAN[0] + (STEEL_WORN[0] - STEEL_CLEAN[0]) * k) * v;
  out[1] = (STEEL_CLEAN[1] + (STEEL_WORN[1] - STEEL_CLEAN[1]) * k) * v;
  out[2] = (STEEL_CLEAN[2] + (STEEL_WORN[2] - STEEL_CLEAN[2]) * k) * v;
  // Grime pools in patches that spread as the deck wears; rust flecks the worst of it.
  if (wear > 0.1) {
    const cover = Math.max(0, Math.min(1, (grimeNoise(gx, gy, seed) + wear * 0.75 - 0.92) * 3.2));
    if (cover > 0) mix(out, GRIME, cover * 0.62);
    if (wear > 0.55 && hash2(gx, gy, seed + 73) < (wear - 0.55) * 0.3 * (0.4 + cover)) mix(out, RUST, 0.55);
  }
  return out;
}

/** Plate shade tile edge (texels, a power of two): sixteen plates a side. */
const SHADE_TILE = 256;
let shadeTile: Float32Array | null = null;

/**
 * The bare deck's light and shade at texel (gx, gy), before wear: 0 in a
 * seam, otherwise each plate's own tone, brushed along or across it, its
 * bevel and its rivets. Made once as a seamless tile.
 */
function plateShade(gx: number, gy: number): number {
  if (!shadeTile) {
    shadeTile = new Float32Array(SHADE_TILE * SHADE_TILE);
    for (let y = 0; y < SHADE_TILE; y++) {
      for (let x = 0; x < SHADE_TILE; x++) {
        const lx = x & (PLATE - 1), ly = y & (PLATE - 1);
        if (lx === 0 || ly === 0) continue;
        const px = x >> 4, py = y >> 4;
        const plate = hash2(px, py, 61);
        let v = 0.95 + plate * 0.09;
        const along = hash2(px, py, 62) < 0.5;
        v *= 0.985 + hash2(along ? y : x, along ? px : py, 63) * 0.03;
        v *= 0.99 + hash2(x, y, 64) * 0.02;
        // Bevel: lit along the top and left, shaded along the bottom and right.
        if (lx === 1 || ly === 1) v *= 1.1;
        else if (lx === PLATE - 1 || ly === PLATE - 1) v *= 0.8;
        const rx = lx === RIVET_AT || lx === PLATE - RIVET_AT, ry = ly === RIVET_AT || ly === PLATE - RIVET_AT;
        if (rx && ry) v *= 1.28;
        else if ((lx === RIVET_AT + 1 || lx === PLATE - RIVET_AT + 1) && (ly === RIVET_AT + 1 || ly === PLATE - RIVET_AT + 1)) v *= 0.78;
        shadeTile[y * SHADE_TILE + x] = v;
      }
    }
  }
  return shadeTile[(gy & (SHADE_TILE - 1)) * SHADE_TILE + (gx & (SHADE_TILE - 1))];
}

/** Grime noise tile edge (texels): wide enough that its repeats don't show. */
const GRIME_TILE = 256;
let grimeTile: Float32Array | null = null;
let grimeSeed = NaN;

/** Patchy grime noise (0..1) at texel (gx, gy), from a seamless tile made once per seed. */
function grimeNoise(gx: number, gy: number, seed: number): number {
  if (grimeSeed !== seed || !grimeTile) {
    grimeTile = new Float32Array(GRIME_TILE * GRIME_TILE);
    for (let y = 0; y < GRIME_TILE; y++) {
      for (let x = 0; x < GRIME_TILE; x++) {
        grimeTile[y * GRIME_TILE + x] = seamless(x, y, 16, seed + 71) * 0.7 + seamless(x, y, 48, seed + 72) * 0.3;
      }
    }
    grimeSeed = seed;
  }
  return grimeTile[(gy & (GRIME_TILE - 1)) * GRIME_TILE + (gx & (GRIME_TILE - 1))];
}

/** Smooth value noise over a `GRIME_TILE` tile with `cells` lattice cells a side. */
function seamless(x: number, y: number, cells: number, seed: number): number {
  const step = GRIME_TILE / cells;
  const fx = x / step, fy = y / step;
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const tx = fx - x0, ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
  const x1 = (x0 + 1) % cells, y1 = (y0 + 1) % cells;
  const a = hash2(x0, y0, seed), b = hash2(x1, y0, seed), c = hash2(x0, y1, seed), d = hash2(x1, y1, seed);
  const top = a + (b - a) * sx;
  return top + (c + (d - c) * sx - top) * sy;
}

const STONE: RGB = [74, 69, 64];
const MORTAR: RGB = [26, 24, 23];

/** Colour of the flagstones at texel (gx, gy), into `out`. */
export function stoneColor(gx: number, gy: number, out: RGB): RGB {
  const course = Math.floor(gy / COURSE);
  const off = mod(course, 2) ? BRICK_W / 2 : 0;
  const lx = mod(gx + off, BRICK_W), ly = mod(gy, COURSE);
  const edge = Math.min(lx, BRICK_W - 1 - lx, ly, COURSE - 1 - ly);
  if (edge === 0) {
    out[0] = MORTAR[0]; out[1] = MORTAR[1]; out[2] = MORTAR[2];
    return out;
  }
  const bx = Math.floor((gx + off) / BRICK_W);
  let t = (0.8 + hash2(bx, course, 91) * 0.28) * (0.93 + hash2(gx, gy, 92) * 0.12);
  // A worn, darker rim just inside the mortar.
  if (edge === 1) t *= 0.9;
  // Now and then a chip or pit.
  if (hash2(gx, gy, 93) < 0.025) t *= 0.62;
  out[0] = STONE[0] * t; out[1] = STONE[1] * t; out[2] = STONE[2] * t;
  return out;
}

/** Blend `c` toward `to` by `k`, in place. */
export function mix(c: RGB, to: readonly number[], k: number): RGB {
  c[0] += (to[0] - c[0]) * k;
  c[1] += (to[1] - c[1]) * k;
  c[2] += (to[2] - c[2]) * k;
  return c;
}
