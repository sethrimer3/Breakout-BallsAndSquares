import { ART_PIXEL, RAZOR_BLOOM } from "../config";
import type { CameraSystem } from "../systems/CameraSystem";
import type { Shuriken, ShurikenSystem } from "../systems/ShurikenSystem";
import { fillArtPixel } from "./pixelFx";

/** Steel palette: shadowed rim, shadowed face, lit face, glinting tips and lit rim, the center hole. */
const OUTLINE = "#56636f";
const SHADE = "#7f8d9c";
const LIT = "#cfdbe6";
const TIP = "#f4f8fb";
const HOLE = "#0b0f14";
/** Razor Bloom stars run hot while they grind. */
const RAZOR_LIT = "#ffd2b0";
const RAZOR_TIP = "#ffffff";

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
  return radius * (inner + (1 - inner) * toTip ** 1.5);
}

/** True when the art-pixel offset (lx, ly) from the star's center is inside a star rotated by `rot`. */
export function insideStar(lx: number, ly: number, points: number, radius: number, rot: number): boolean {
  const r = Math.hypot(lx, ly);
  if (r > radius + 0.35) return false;
  if (r < 0.75) return true;
  return r <= starEdge(Math.atan2(ly, lx) - rot, points, radius) + 0.35;
}

/**
 * Draw every live star as pixel art on the world-aligned art-pixel grid: the
 * star is rasterized each frame at its current spin, with a shaded rim, a
 * face lit from the upper left, glinting tips and a hole in the middle. A star
 * about to shatter flashes white for its last instants.
 */
export function drawShuriken(ctx: CanvasRenderingContext2D, cam: CameraSystem, system: ShurikenSystem): void {
  if (system.activeCount === 0) return;
  for (const sh of system.items) {
    if (!sh.active) continue;
    const sx = cam.worldToScreenX(sh.x);
    const sy = cam.worldToScreenY(sh.y);
    if (sx < -24 || sy < -24 || sx > cam.viewW + 24 || sy > cam.viewH + 24) continue;
    drawStar(ctx, cam, sh);
  }
}

function drawStar(ctx: CanvasRenderingContext2D, cam: CameraSystem, sh: Shuriken): void {
  const radius = shurikenRadius(sh.points, sh.mini) * sh.sizeScale;
  const reach = Math.ceil(radius + 1);
  const cgx = Math.floor(sh.x / ART_PIXEL);
  const cgy = Math.floor(sh.y / ART_PIXEL);
  const ox = sh.x / ART_PIXEL;
  const oy = sh.y / ART_PIXEL;
  const flash = sh.stuck && sh.fuse < 0.08 && sh.kind !== "razor";
  const grinding = sh.stuck && sh.kind === "razor" && !sh.mini && sh.host !== "air";
  const hot = grinding ? Math.min(1, (sh.maxFuse - sh.fuse) / Math.max(RAZOR_BLOOM.tick, sh.maxFuse)) : 0;
  const inside = (gx: number, gy: number): boolean =>
    insideStar(gx + 0.5 - ox, gy + 0.5 - oy, sh.points, radius, sh.rotation);
  for (let gy = cgy - reach; gy <= cgy + reach; gy++) {
    for (let gx = cgx - reach; gx <= cgx + reach; gx++) {
      if (!inside(gx, gy)) continue;
      const lx = gx + 0.5 - ox;
      const ly = gy + 0.5 - oy;
      const r = Math.hypot(lx, ly);
      const edge = !inside(gx + 1, gy) || !inside(gx - 1, gy) || !inside(gx, gy + 1) || !inside(gx, gy - 1);
      let color: string;
      if (r < 0.75 && !sh.mini) color = HOLE;
      else if (flash) color = TIP;
      else if (r > radius * 0.78) color = grinding && hot > 0.5 ? RAZOR_TIP : TIP;
      else if (edge) color = lx + ly < 0 ? TIP : OUTLINE;
      else color = lx + ly < 0 ? (grinding && hot > 0.3 ? RAZOR_LIT : LIT) : SHADE;
      ctx.fillStyle = color;
      fillArtPixel(ctx, cam, gx, gy);
    }
  }
}
