import { hash2 } from "../core/math";
import type { CameraSystem } from "../systems/CameraSystem";
import type { Game } from "../Game";
import type { LightQuality } from "../systems/LightingSystem";
import { LIGHT_KIND } from "../world/PixelWorld";
import { roomLightIndicesInCells, visibleRoomLightIndices } from "./RoomLightIndex";
import { TEX } from "./materials";
import { FLOOR_MAT, metalHeight, stoneHeight } from "./floorMaterials";

/**
 * A bump map for the floors, so the side of each deck plate's bevel and
 * rivet, and of each flagstone, facing a soldier's glow, a muzzle flash, a
 * fire or a ceiling panel brightens and the side facing away darkens.
 *
 * Inspired by Tower Defense's `GroundRelief` (slope against the direction to
 * each light, a grazing light height), but the world here is far too big for
 * world-sized masks and its view moves and zooms, so:
 * - Each floor material (`floorMaterials.ts`: metal deck, stone, and a plain
 *   concrete grain for anything else) has one small seamless height tile
 *   (`RELIEF_PERIOD` floor texels), its slope baked once (`floorSlopeTiles`),
 *   and each cell reads the tile of its own material
 *   (`TerrainRenderer.floorMaterials`), so the bumps match the paint.
 * - The light is worked out on the CPU in floor-texel space (four texels a
 *   cell), only over the lit part of the view: each light adds its falloff
 *   times the slope toward it (`addReliefLight`, no square roots), so a few
 *   tens of thousands of texels at the default zoom. Zoomed far out, where
 *   the bumps are too fine to see, it fades away rather than grow.
 * - The steady ceiling panels are added once into a cached field padded
 *   round the view; floor-texel space doesn't change with zoom, so it lasts
 *   until the view leaves it, a panel goes out, or (at most twice a second)
 *   the floors under it change. Only soldiers, muzzle flashes, fires and
 *   flickering lights are added each frame.
 * - The result is one small image, uploaded and scaled up crisply like the
 *   floor itself.
 *
 * It is drawn onto the albedo scene right after the floor and before the
 * lightmap multiply, so the light's colour, its shadows and the fog all
 * apply to the relief for free: a bump behind a wall stays dark.
 */

/** Height tile edge, in floor texels: a power of two and a multiple of `TEX` (32 cells). */
export const RELIEF_PERIOD = 128;
/** The light's height over the floor, as a share of its reach: lower is more grazing. */
const LIGHT_HEIGHT = 0.24;
/** Highlight colour the lit faces lean toward (the lightmap tints it after). */
const LIT_RGB = [226, 222, 212] as const;
/** How strongly lit and shaded faces show. */
const LIT = 0.38;
const SHADE = 0.48;
/** Slope scale for the metal and stone height patterns (a full seam reads steep). */
const MATERIAL_SLOPE = 1.7;
/** Seconds between rebuilds of the panels' cached relief while floors keep changing. */
const FIXED_REFRESH = 0.5;
/** Ceiling panels' share of the relief light (they are broad and soft). */
const PANEL_K = 0.75;
/** Spare floor texels cached round the view for the steady panels, as a share of the view. */
const FIXED_MARGIN = 0.35;
/**
 * Floor texels in view at which the relief starts to fade, and is gone: the
 * work grows with them, and far out the bumps are too fine to see anyway.
 */
const FADE_TEXELS = 100_000;
const MAX_TEXELS = 150_000;
const FADE_TEXELS_MOBILE = 60_000;
const MAX_TEXELS_MOBILE = 90_000;
/** Cap on moving lights a frame, by shadow ray quality. */
const LIGHT_BUDGET: Record<LightQuality, number> = { high: 96, medium: 56, low: 24 };
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const LIT_RGB_32 = LIT_RGB[0] | (LIT_RGB[1] << 8) | (LIT_RGB[2] << 16);

/** Falloff over the slant to the light, by squared distance (as a share of the reach squared). */
const LUT_SIZE = 1024;
const FALL_LUT = new Float32Array(LUT_SIZE + 1);
for (let i = 0; i <= LUT_SIZE; i++) {
  const d = Math.sqrt(i / LUT_SIZE);
  FALL_LUT[i] = Math.pow(Math.max(0, 1 - d), 1.1) / Math.sqrt(d * d + LIGHT_HEIGHT * LIGHT_HEIGHT);
}

/** Whether a room light's level never changes while it stands (so its relief can be cached). */
const steadyKind = (kind: number): boolean => kind === LIGHT_KIND.bright || kind === LIGHT_KIND.dim;

/** Smooth, seamless value noise over a `period` tile with `cells` lattice cells a side. */
function tiledNoise(x: number, y: number, period: number, cells: number, seed: number): number {
  const step = period / cells;
  const fx = x / step, fy = y / step;
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const tx = fx - x0, ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
  const w = (v: number): number => ((v % cells) + cells) % cells;
  const a = hash2(w(x0), w(y0), seed), b = hash2(w(x0 + 1), w(y0), seed);
  const c = hash2(w(x0), w(y0 + 1), seed), d = hash2(w(x0 + 1), w(y0 + 1), seed);
  return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
}

/** The floor's height tile: `period`² values, roughly 0..1, seamless at its edges. */
export function reliefHeight(period = RELIEF_PERIOD): Float32Array {
  const h = new Float32Array(period * period);
  const at = (x: number, y: number): number => (((y % period) + period) % period) * period + (((x % period) + period) % period);
  for (let y = 0; y < period; y++) {
    for (let x = 0; x < period; x++) {
      h[y * period + x] =
        0.3 * tiledNoise(x, y, period, 8, 11) +
        0.34 * tiledNoise(x, y, period, 32, 12) +
        0.08 * hash2(x, y, 13);
    }
  }
  // Pits: small round dents, deepest in the middle.
  for (let i = 0; i < 70; i++) {
    const px = hash2(i, 0, 21) * period, py = hash2(i, 1, 21) * period;
    const r = 0.9 + hash2(i, 2, 21) * 1.6, depth = 0.25 + hash2(i, 3, 21) * 0.35;
    const reach = Math.ceil(r);
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const x = Math.floor(px) + dx, y = Math.floor(py) + dy;
        const d = Math.hypot(x + 0.5 - px, y + 0.5 - py) / r;
        if (d < 1) h[at(x, y)] -= depth * (1 - d * d);
      }
    }
  }
  // Hairline scratches: wandering one-texel grooves.
  for (let i = 0; i < 9; i++) {
    let x = hash2(i, 0, 31) * period, y = hash2(i, 1, 31) * period;
    let angle = hash2(i, 2, 31) * Math.PI * 2;
    const length = 14 + Math.floor(hash2(i, 3, 31) * 36);
    for (let s = 0; s < length; s++) {
      h[at(Math.floor(x), Math.floor(y))] -= 0.22;
      angle += (hash2(i, s, 32) - 0.5) * 0.5;
      x += Math.cos(angle);
      y += Math.sin(angle);
    }
  }
  return h;
}

/** The height tile's seamless Sobel slope, scaled so the steepest few percent reach 1. */
export function reliefSlopes(height: Float32Array, period = RELIEF_PERIOD): { gx: Float32Array; gy: Float32Array } {
  const n = period * period;
  const gx = new Float32Array(n), gy = new Float32Array(n);
  const h = (x: number, y: number): number => height[((y + period) % period) * period + ((x + period) % period)];
  const sizes = new Float32Array(n);
  for (let y = 0; y < period; y++) {
    for (let x = 0; x < period; x++) {
      const a = h(x - 1, y - 1), b = h(x, y - 1), c = h(x + 1, y - 1);
      const d = h(x - 1, y), f = h(x + 1, y);
      const g = h(x - 1, y + 1), k = h(x, y + 1), m = h(x + 1, y + 1);
      const i = y * period + x;
      gx[i] = (c + 2 * f + m - a - 2 * d - g) / 8;
      gy[i] = (g + 2 * k + m - a - 2 * b - c) / 8;
      sizes[i] = Math.max(Math.abs(gx[i]), Math.abs(gy[i]));
    }
  }
  sizes.sort();
  const gain = 1 / Math.max(1e-4, sizes[Math.floor(n * 0.94)]);
  for (let i = 0; i < n; i++) {
    gx[i] = Math.max(-1.5, Math.min(1.5, gx[i] * gain));
    gy[i] = Math.max(-1.5, Math.min(1.5, gy[i] * gain));
  }
  return { gx, gy };
}

/** Texels in one slope tile. */
const TILE_SIZE = RELIEF_PERIOD * RELIEF_PERIOD;

/**
 * The slope tiles, one per `FLOOR_MAT` in order (none is flat), back to back:
 * metal deck plates, stone flagstones, and the plain concrete grain for
 * anything else. Metal and stone keep their true scale so a seam reads as
 * deep as a mortar joint; the grain is scaled to its own steepest.
 */
export function floorSlopeTiles(): { gx: Float32Array; gy: Float32Array } {
  const gx = new Float32Array(TILE_SIZE * 4), gy = new Float32Array(TILE_SIZE * 4);
  const fromHeight = (height: (x: number, y: number) => number, tile: number): void => {
    const h = new Float32Array(TILE_SIZE);
    for (let y = 0; y < RELIEF_PERIOD; y++) for (let x = 0; x < RELIEF_PERIOD; x++) h[y * RELIEF_PERIOD + x] = height(x, y);
    const at = (x: number, y: number): number => h[((y + RELIEF_PERIOD) % RELIEF_PERIOD) * RELIEF_PERIOD + ((x + RELIEF_PERIOD) % RELIEF_PERIOD)];
    for (let y = 0; y < RELIEF_PERIOD; y++) {
      for (let x = 0; x < RELIEF_PERIOD; x++) {
        const sx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1)) / 8;
        const sy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1)) / 8;
        const i = tile * TILE_SIZE + y * RELIEF_PERIOD + x;
        gx[i] = Math.max(-1.5, Math.min(1.5, sx * MATERIAL_SLOPE));
        gy[i] = Math.max(-1.5, Math.min(1.5, sy * MATERIAL_SLOPE));
      }
    }
  };
  fromHeight(metalHeight, FLOOR_MAT.metal);
  fromHeight(stoneHeight, FLOOR_MAT.stone);
  const grain = reliefSlopes(reliefHeight());
  gx.set(grain.gx, FLOOR_MAT.plain * TILE_SIZE);
  gy.set(grain.gy, FLOOR_MAT.plain * TILE_SIZE);
  return { gx, gy };
}

/**
 * Add one light to a relief field: `field` is `fw` × `fh` floor texels whose
 * top-left texel is world texel (`fx0`, `fy0`); the light is at world texel
 * (`lx`, `ly`) with reach `r` texels and strength `k`. Each texel gains its
 * falloff times how far its slope turns toward the light: positive where it
 * faces the light, negative where it faces away.
 */
export function addReliefLight(
  field: Float32Array, fw: number, fh: number, fx0: number, fy0: number,
  lx: number, ly: number, r: number, k: number,
  gx: Float32Array, gy: Float32Array,
  mat?: Uint8Array, matW = 0,
): void {
  const x0 = Math.max(0, Math.floor(lx - r - fx0)), x1 = Math.min(fw, Math.ceil(lx + r - fx0));
  const y0 = Math.max(0, Math.floor(ly - r - fy0)), y1 = Math.min(fh, Math.ceil(ly + r - fy0));
  const inv = 1 / r, wrap = RELIEF_PERIOD - 1;
  const texMask = TEX - 1;
  for (let y = y0; y < y1; y++) {
    const ty = y + fy0;
    const dy = (ly - ty - 0.5) * inv;
    const dy2 = dy * dy;
    if (dy2 >= 1) continue;
    const row = (ty & wrap) * RELIEF_PERIOD;
    const matRow = (ty >> 2) * matW;
    const out = y * fw;
    // Clip away the corners of the light's bounding box. Rounding outwards
    // keeps the original squared-distance test authoritative at the edge.
    const reach = r * Math.sqrt(1 - dy2);
    const left = Math.max(x0, Math.floor(lx - fx0 - 0.5 - reach));
    const right = Math.min(x1, Math.ceil(lx - fx0 - 0.5 + reach));
    // Floor type is constant across TEX texels. Skip the whole run under rock.
    for (let start = left; start < right;) {
      const tx0 = start + fx0;
      const material = mat ? mat[matRow + (tx0 >> 2)] : 0;
      const end = mat ? Math.min(right, start + TEX - (tx0 & texMask)) : right;
      if (!mat || material) {
        const slopeRow = material * TILE_SIZE + row;
        for (let x = start; x < end; x++) {
          const tx = x + fx0;
          const dx = (lx - tx - 0.5) * inv;
          const d2 = dx * dx + dy2;
          if (d2 >= 1) continue;
          // Height rising toward the light means the surface faces away from it.
          const s = slopeRow + (tx & wrap);
          field[out + x] -= k * FALL_LUT[(d2 * LUT_SIZE) | 0] * (gx[s] * dx + gy[s] * dy);
        }
      }
      start = end;
    }
  }
}

/** A light on the relief, in world units; `k` is its strength (0..1). */
interface ReliefLight { x: number; y: number; r: number; k: number }

export class FloorRelief {
  private readonly coarsePointer = typeof matchMedia === "function" ? matchMedia("(pointer: coarse)") : null;
  private slopes: { gx: Float32Array; gy: Float32Array } | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private canvasCtx: CanvasRenderingContext2D | null = null;
  private image: ImageData | null = null;
  private data32: Uint32Array | null = null;
  private field = new Float32Array(0);
  private lights: ReliefLight[] = Array.from({ length: LIGHT_BUDGET.high }, () => ({ x: 0, y: 0, r: 0, k: 0 }));
  /** The steady ceiling panels' relief over a padded box round the view, in floor texels. */
  private fixed: {
    field: Float32Array; x0: number; y0: number; x1: number; y1: number; key: number; fixtures: unknown;
    /** The floors' version it was built on, and when. */
    floors: number; built: number;
  } | null = null;
  /** Whether a lit steady panel reaches the view this frame, and its clamped texel bounds. */
  private fixedLit = false;
  private fixedVisX0 = 0;
  private fixedVisY0 = 0;
  private fixedVisX1 = 0;
  private fixedVisY1 = 0;
  private lastStaticKey = "";
  private readonly steadyLights: number[] = [];
  private fixedCandidates: readonly number[] = [];
  private fixedCandidateCount = 0;

  /** Collect the moving lights that reach the view; returns how many. */
  private gather(game: Game, cam: CameraSystem, vx0: number, vy0: number, vx1: number, vy1: number, now: number): number {
    let n = 0;
    const cap = LIGHT_BUDGET[game.lighting.quality] ?? LIGHT_BUDGET.high;
    const add = (x: number, y: number, r: number, k: number): void => {
      if (n >= cap || k <= 0.02 || r <= 0) return;
      if (x + r < vx0 || y + r < vy0 || x - r > vx1 || y - r > vy1) return;
      const l = this.lights[n++];
      l.x = x; l.y = y; l.r = r; l.k = Math.min(1, k);
    };
    // Muzzle flashes first: they are the brightest and the shortest-lived.
    const flashMult = game.muzzleFlashMultiplier;
    if (flashMult > 0) {
      for (const fl of game.flashes) {
        add(fl.x, fl.y, fl.radius, Math.pow(Math.max(0, fl.life / fl.maxLife), 0.65) * flashMult);
      }
    }
    const lighting = game.lighting;
    for (let i = 0; i < lighting.softCount; i++) {
      const l = lighting.softLights[i];
      // A soldier's own glow stays gentle so gunfire stands out against it.
      add(l.x, l.y, l.radius, l.strength * (l.warm ? 1 : 0.55));
    }
    // Flickering tubes and Blight glows change every frame; steady panels are cached.
    for (const i of visibleRoomLightIndices(game.world, cam)) {
      const f = lighting.fixtures[i];
      if (!f || steadyKind(f.light.kind)) continue;
      add(f.x, f.y, f.radius, game.terrain.lightLevel(f.light, now) * PANEL_K);
    }
    return n;
  }

  /**
   * Make sure the steady panels' relief covers texels (tx0, ty0)..(tx1, ty1),
   * and note whether any of them lights that view.
   */
  private syncFixed(game: Game, now: number, tx0: number, ty0: number, tx1: number, ty1: number, unit: number): void {
    const { gx, gy } = this.slopes!;
    const mats = game.terrain.floorMaterials;
    const fixtures = game.lighting.fixtures;
    const f = this.fixed;
    const inside = f !== null && f.fixtures === fixtures && this.fixedCandidateCount === fixtures.length &&
      tx0 >= f.x0 && ty0 >= f.y0 && tx1 <= f.x1 && ty1 <= f.y1;
    let x0: number, y0: number, x1: number, y1: number;
    if (inside) ({ x0, y0, x1, y1 } = f!);
    else {
      const mx = Math.ceil((tx1 - tx0) * FIXED_MARGIN), my = Math.ceil((ty1 - ty0) * FIXED_MARGIN);
      x0 = Math.max(0, tx0 - mx); y0 = Math.max(0, ty0 - my);
      x1 = Math.min(game.world.width * TEX, tx1 + mx); y1 = Math.min(game.world.height * TEX, ty1 + my);
    }
    if (!inside) {
      this.fixedCandidates = roomLightIndicesInCells(game.world, x0 / TEX, y0 / TEX, x1 / TEX, y1 / TEX).slice();
      this.fixedCandidateCount = fixtures.length;
    }
    // Which steady panels light the box: they go out when shot or overgrown.
    let key = 0;
    const lit = this.steadyLights;
    lit.length = 0;
    this.fixedLit = false;
    let fvx0 = tx1, fvy0 = ty1, fvx1 = tx0, fvy1 = ty0;
    for (const i of this.fixedCandidates) {
      const fx = fixtures[i];
      if (!fx || !steadyKind(fx.light.kind)) continue;
      const R = fx.radius / unit, cx = fx.x / unit, cy = fx.y / unit;
      if (cx + R < x0 || cy + R < y0 || cx - R > x1 || cy - R > y1) continue;
      if (game.terrain.lightLevel(fx.light, now) <= 0.02) continue;
      lit.push(i);
      key = (Math.imul(key, 31) + i + 1) | 0;
      if (cx + R >= tx0 && cy + R >= ty0 && cx - R <= tx1 && cy - R <= ty1) {
        this.fixedLit = true;
        const px0 = Math.max(tx0, Math.floor(cx - R));
        const py0 = Math.max(ty0, Math.floor(cy - R));
        const px1 = Math.min(tx1, Math.ceil(cx + R));
        const py1 = Math.min(ty1, Math.ceil(cy + R));
        if (px0 < fvx0) fvx0 = px0;
        if (py0 < fvy0) fvy0 = py0;
        if (px1 > fvx1) fvx1 = px1;
        if (py1 > fvy1) fvy1 = py1;
      }
    }
    this.fixedVisX0 = fvx0;
    this.fixedVisY0 = fvy0;
    this.fixedVisX1 = fvx1;
    this.fixedVisY1 = fvy1;
    // Dug-out floors change the slopes under the panels too, but at most
    // twice a second, so a firefight doesn't rebuild the field every frame.
    const floors = game.terrain.floorVersion;
    if (inside && key === f!.key && (floors === f!.floors || now - f!.built < FIXED_REFRESH)) return;
    const w = x1 - x0, h = y1 - y0;
    const field = f && f.field.length >= w * h ? f.field : new Float32Array(w * h);
    field.fill(0, 0, w * h);
    for (const i of lit) {
      const fx = fixtures[i]!;
      addReliefLight(field, w, h, x0, y0, fx.x / unit, fx.y / unit, fx.radius / unit,
        Math.min(1, game.terrain.lightLevel(fx.light, now) * PANEL_K), gx, gy, mats, game.world.width);
    }
    this.fixed = { field, x0, y0, x1, y1, key, fixtures, floors, built: now };
  }

  /**
   * Light the floor's relief. Call with `ctx` in CSS pixels (the renderer's
   * dpr transform), after the floor and before the terrain.
   */
  draw(ctx: CanvasRenderingContext2D, game: Game, dpr: number): void {
    if (typeof document === "undefined") return;
    const mats = game.terrain.floorMaterials;
    const cam = game.camera;
    const world = game.world;
    const unit = world.cellSize / TEX; // world units per floor texel
    // When zoomed far out a texel is under a device pixel: the relief can't show.
    if (unit * cam.zoom * dpr < 1) return;
    const vx0 = cam.screenToWorldX(0), vy0 = cam.screenToWorldY(0);
    const vx1 = cam.screenToWorldX(cam.viewW), vy1 = cam.screenToWorldY(cam.viewH);
    const vt0 = Math.max(0, Math.floor(vx0 / unit)), vu0 = Math.max(0, Math.floor(vy0 / unit));
    const vt1 = Math.min(world.width * TEX, Math.ceil(vx1 / unit)), vu1 = Math.min(world.height * TEX, Math.ceil(vy1 / unit));
    if (vt1 <= vt0 || vu1 <= vu0) return;
    const viewTexels = (vx1 - vx0) * (vy1 - vy0) / (unit * unit);
    const mobile = this.coarsePointer?.matches ?? false;
    const maxTexels = mobile ? MAX_TEXELS_MOBILE : MAX_TEXELS;
    const fadeTexels = mobile ? FADE_TEXELS_MOBILE : FADE_TEXELS;
    if (viewTexels >= maxTexels) return;
    const fade = Math.min(1, (maxTexels - viewTexels) / (maxTexels - fadeTexels));
    this.slopes ??= floorSlopeTiles();
    const { gx, gy } = this.slopes;
    const now = performance.now() / 1000;
    const n = this.gather(game, cam, vx0, vy0, vx1, vy1, now);
    this.syncFixed(game, now, vt0, vu0, vt1, vu1, unit);
    if (n === 0 && !this.fixedLit) return;

    // Tighten to the union of lit steady panels and moving lights, clamped to view.
    let tx0 = this.fixedLit ? this.fixedVisX0 : vt1;
    let ty0 = this.fixedLit ? this.fixedVisY0 : vu1;
    let tx1 = this.fixedLit ? this.fixedVisX1 : vt0;
    let ty1 = this.fixedLit ? this.fixedVisY1 : vu0;
    if (n > 0) {
      let lx0 = Infinity, ly0 = Infinity, lx1 = -Infinity, ly1 = -Infinity;
      for (let i = 0; i < n; i++) {
        const l = this.lights[i];
        if (l.x - l.r < lx0) lx0 = l.x - l.r;
        if (l.y - l.r < ly0) ly0 = l.y - l.r;
        if (l.x + l.r > lx1) lx1 = l.x + l.r;
        if (l.y + l.r > ly1) ly1 = l.y + l.r;
      }
      const mx0 = Math.max(vt0, Math.floor(lx0 / unit));
      const my0 = Math.max(vu0, Math.floor(ly0 / unit));
      const mx1 = Math.min(vt1, Math.ceil(lx1 / unit));
      const my1 = Math.min(vu1, Math.ceil(ly1 / unit));
      if (mx0 < tx0) tx0 = mx0;
      if (my0 < ty0) ty0 = my0;
      if (mx1 > tx1) tx1 = mx1;
      if (my1 > ty1) ty1 = my1;
    }
    const w = tx1 - tx0, h = ty1 - ty0;
    if (w <= 0 || h <= 0) return;

    // If only cached steady panels are active and nothing changed, reuse the uploaded canvas directly.
    const fixed = this.fixedLit ? this.fixed! : null;
    const staticKey = n === 0 && fixed
      ? `${fixed.key}:${fixed.built}:${fixed.floors}:${tx0}:${ty0}:${tx1}:${ty1}:${Math.round(fade * 1000)}`
      : "";
    if (staticKey && staticKey === this.lastStaticKey && this.canvas) {
      const sx0 = Math.round(cam.worldToScreenX(tx0 * unit)), sy0 = Math.round(cam.worldToScreenY(ty0 * unit));
      const sx1 = Math.round(cam.worldToScreenX(tx1 * unit)), sy1 = Math.round(cam.worldToScreenY(ty1 * unit));
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.drawImage(this.canvas, 0, 0, w, h, sx0, sy0, sx1 - sx0, sy1 - sy0);
      ctx.restore();
      return;
    }
    this.lastStaticKey = staticKey;

    // The field: the cached panels, then this frame's moving lights.
    if (this.field.length < w * h) this.field = new Float32Array(Math.ceil(w * h * 1.25));
    const field = this.field;
    if (fixed) {
      const fw = fixed.x1 - fixed.x0;
      for (let y = 0; y < h; y++) {
        const src = (y + ty0 - fixed.y0) * fw + (tx0 - fixed.x0);
        field.set(fixed.field.subarray(src, src + w), y * w);
      }
    } else field.fill(0, 0, w * h);
    for (let i = 0; i < n; i++) {
      const l = this.lights[i];
      addReliefLight(field, w, h, tx0, ty0, l.x / unit, l.y / unit, l.r / unit, l.k, gx, gy, mats, world.width);
    }

    // To pixels, on the floors only (`floorMaterials`): lit faces lean
    // toward the highlight, faces turned away toward black.
    if (!this.image || this.image.width < w || this.image.height < h) {
      this.image = new ImageData(Math.max(w, this.image?.width ?? 0), Math.max(h, this.image?.height ?? 0));
      this.data32 = LITTLE_ENDIAN ? new Uint32Array(this.image.data.buffer) : null;
      this.canvas ??= document.createElement("canvas");
      this.canvas.width = this.image.width;
      this.canvas.height = this.image.height;
      this.canvasCtx = this.canvas.getContext("2d")!;
    }
    const img = this.image, iw = img.width;
    const W = world.width;
    const litA = LIT * 255 * fade, shadeA = SHADE * 255 * fade;
    const data32 = this.data32;
    const texMask = TEX - 1;
    if (data32) {
      for (let y = 0; y < h; y++) {
        const row = ((y + ty0) >> 2) * W;
        const pRow = y * iw;
        const fRow = y * w;
        for (let start = 0; start < w;) {
          const txStart = start + tx0;
          const end = Math.min(w, start + TEX - (txStart & texMask));
          if (mats[row + (txStart >> 2)] === 0) {
            for (let x = start; x < end; x++) data32[pRow + x] = 0;
          } else {
            for (let x = start; x < end; x++) {
              const v = field[fRow + x];
              if (v >= 0.01) {
                const a = v * litA;
                data32[pRow + x] = LIT_RGB_32 | ((a >= 255 ? 255 : (a + 0.5) | 0) << 24);
              } else if (v <= -0.01) {
                const a = -v * shadeA;
                data32[pRow + x] = (a >= 255 ? 255 : (a + 0.5) | 0) << 24;
              } else {
                data32[pRow + x] = 0;
              }
            }
          }
          start = end;
        }
      }
    } else {
      const data = img.data;
      for (let y = 0; y < h; y++) {
        const row = ((y + ty0) >> 2) * W;
        let p = y * iw * 4;
        const f = y * w;
        for (let x = 0; x < w; x++, p += 4) {
          const v = field[f + x];
          if ((v < 0.01 && v > -0.01) || mats[row + ((x + tx0) >> 2)] === 0) {
            data[p + 3] = 0;
            continue;
          }
          if (v > 0) {
            data[p] = LIT_RGB[0]; data[p + 1] = LIT_RGB[1]; data[p + 2] = LIT_RGB[2];
            data[p + 3] = v * litA;
          } else {
            data[p] = data[p + 1] = data[p + 2] = 0;
            data[p + 3] = -v * shadeA;
          }
        }
      }
    }
    const canvas = this.canvas!;
    this.canvasCtx!.putImageData(img, 0, 0, 0, 0, w, h);

    const sx0 = Math.round(cam.worldToScreenX(tx0 * unit)), sy0 = Math.round(cam.worldToScreenY(ty0 * unit));
    const sx1 = Math.round(cam.worldToScreenX(tx1 * unit)), sy1 = Math.round(cam.worldToScreenY(ty1 * unit));
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.drawImage(canvas, 0, 0, w, h, sx0, sy0, sx1 - sx0, sy1 - sy0);
    ctx.restore();
  }
}
