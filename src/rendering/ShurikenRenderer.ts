import { RAZOR_BLOOM } from "../config";
import type { CameraSystem } from "../systems/CameraSystem";
import type { ShurikenSystem } from "../systems/ShurikenSystem";
import { drawPixelSprite } from "./pixelFx";

/** Steel palette: shadowed rim, shadowed face, lit face, glinting tips and lit rim, the center hole. */
const OUTLINE = "#56636f";
const SHADE = "#7f8d9c";
const LIT = "#cfdbe6";
const TIP = "#f4f8fb";
const HOLE = "#0b0f14";
/** Razor Bloom stars run hot while they grind. */
const RAZOR_LIT = "#ffd2b0";
const RAZOR_TIP = "#ffffff";

const STAR_ROT_STEPS = 32;
const starSpriteCache = new Map<string, HTMLCanvasElement>();

/** Outer radius (art pixels) of a star: bigger stars for more points, so every point still reads. */
export function shurikenRadius(points: number, mini: boolean): number {
  return mini ? 2.6 : 4.2 + 0.4 * (points - 3);
}

/** Radius of the star's edge at angle `a` (local, unrotated): tips at a = 2πk/n, valleys between. */
export function starEdge(a: number, points: number, radius: number): number {
  const k = (a * points) / (Math.PI * 2);
  const f = k - Math.floor(k);
  const toTip = Math.abs(f - 0.5) * 2; // 1 at a tip, 0 midway between tips
  const inner = points <= 4 ? 0.38 : points <= 6 ? 0.5 : 0.6;
  return radius * (inner + (1 - inner) * toTip * Math.sqrt(toTip));
}

/** True when the art-pixel offset (lx, ly) from the star's center is inside a star rotated by `rot`. */
export function insideStar(lx: number, ly: number, points: number, radius: number, rot: number): boolean {
  const r2 = lx * lx + ly * ly;
  const maxR = radius + 0.35;
  if (r2 > maxR * maxR) return false;
  if (r2 < 0.5625) return true; // 0.75^2
  return Math.sqrt(r2) <= starEdge(Math.atan2(ly, lx) - rot, points, radius) + 0.35;
}

/**
 * Bake a quantized rotated shuriken sprite once per `(points, mini, radius, rotStep, mode)`
 * so drawing a spinning star costs a single `drawImage` instead of ~500 trig calls + ~60 fillRects.
 */
function starSprite(points: number, mini: boolean, radius: number, rotStep: number, mode: number): HTMLCanvasElement {
  const rKey = Math.round(radius * 4);
  const key = `${points}|${mini ? 1 : 0}|${rKey}|${rotStep}|${mode}`;
  const cached = starSpriteCache.get(key);
  if (cached) return cached;

  const rActual = rKey / 4;
  const rot = (rotStep / STAR_ROT_STEPS) * Math.PI * 2;
  const reach = Math.ceil(rActual + 1);
  const size = reach * 2 + 1;
  const mask = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    const ly = y - reach;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      if (insideStar(x - reach, ly, points, rActual, rot)) mask[row + x] = 1;
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext("2d")!;
  const flash = mode === 3;
  const hotHi = mode === 2;
  const hotLo = mode >= 1 && mode < 3;
  const tipThresh = rActual * 0.78;
  let lastFill = "";
  for (let y = 0; y < size; y++) {
    const ly = y - reach;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      if (!mask[row + x]) continue;
      const lx = x - reach;
      const r = Math.sqrt(lx * lx + ly * ly);
      const edge =
        x === 0 || x === size - 1 || y === 0 || y === size - 1 ||
        !mask[row + x - 1] || !mask[row + x + 1] || !mask[row - size + x] || !mask[row + size + x];
      let color: string;
      if (r < 0.75 && !mini) color = HOLE;
      else if (flash) color = TIP;
      else if (r > tipThresh) color = hotHi ? RAZOR_TIP : TIP;
      else if (edge) color = lx + ly < 0 ? TIP : OUTLINE;
      else color = lx + ly < 0 ? (hotLo ? RAZOR_LIT : LIT) : SHADE;
      if (color !== lastFill) { g.fillStyle = color; lastFill = color; }
      g.fillRect(x, y, 1, 1);
    }
  }
  if (starSpriteCache.size >= 512) starSpriteCache.clear();
  starSpriteCache.set(key, canvas);
  return canvas;
}

/**
 * Draw every live star as pixel art on the world-aligned art-pixel grid: the
 * star is rasterized from a cached quantized spin sprite, with a shaded rim, a
 * face lit from the upper left, glinting tips and a hole in the middle. A star
 * about to shatter flashes white for its last instants.
 */
export function drawShuriken(ctx: CanvasRenderingContext2D, cam: CameraSystem, system: ShurikenSystem): void {
  if (system.activeCount === 0) return;
  const camX = cam.x, camY = cam.y, zoom = cam.zoom;
  const vw = cam.viewW, vh = cam.viewH, halfW = vw * 0.5, halfH = vh * 0.5;
  const rotScale = STAR_ROT_STEPS / (Math.PI * 2);
  for (const sh of system.items) {
    if (!sh.active) continue;
    const sx = (sh.x - camX) * zoom + halfW;
    if (sx < -24 || sx > vw + 24) continue;
    const sy = (sh.y - camY) * zoom + halfH;
    if (sy < -24 || sy > vh + 24) continue;
    const radius = shurikenRadius(sh.points, sh.mini) * sh.sizeScale;
    const flash = sh.stuck && sh.fuse < 0.08 && sh.kind !== "razor";
    const grinding = sh.stuck && sh.kind === "razor" && !sh.mini && sh.host !== "air";
    const hot = grinding ? Math.min(1, (sh.maxFuse - sh.fuse) / Math.max(RAZOR_BLOOM.tick, sh.maxFuse)) : 0;
    const mode = flash ? 3 : hot > 0.5 ? 2 : hot > 0.3 ? 1 : 0;
    const rotStep = ((Math.round(sh.rotation * rotScale) % STAR_ROT_STEPS) + STAR_ROT_STEPS) % STAR_ROT_STEPS;
    drawPixelSprite(ctx, cam, starSprite(sh.points, sh.mini, radius, rotStep, mode), sh.x, sh.y);
  }
}
