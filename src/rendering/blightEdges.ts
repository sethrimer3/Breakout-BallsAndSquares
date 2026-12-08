/** Mask pixels per world subcell: a Blight edge is one mask pixel thick, half a subcell. */
export const EDGE_PIXELS_PER_SUB = 2;

/** Inclusive chunk-local subcell bounds to recompute. */
export interface SubcellRegion { x0: number; y0: number; x1: number; y1: number }

export interface BlightGrid {
  readonly subWidth: number;
  readonly subHeight: number;
  isBlightSubAt(sx: number, sy: number): boolean;
}

/**
 * Marks the edge of Blight inside one square of subcells: for every Blight
 * subcell, the row or column of mask pixels on each side that faces something
 * that is not Blight, including corner pixels touching a non-Blight diagonal.
 * The world's border counts as Blight, so it draws no edge.
 * `out` has `subs * EDGE_PIXELS_PER_SUB` pixels a side, 1 for edge, and `solid`
 * is a reusable `(subs + 2)²` scratch. Returns the count inside the updated region.
 */
export function markBlightEdges(
  grid: BlightGrid,
  sx0: number,
  sy0: number,
  subs: number,
  out: Uint8Array,
  solid: Uint8Array,
  /** Only Blight subcells passing this draw edges (e.g. only dormant ones). Omitted: all do. */
  include?: (sx: number, sy: number) => boolean,
  /** Reuse `solid` from the immediately preceding call for the same unchanged grid/rectangle. */
  reuseSnapshot = false,
  /** Only this region of `out` is written; `solid` samples a one-subcell border too. Reuse requires the same region. */
  region?: SubcellRegion,
): number {
  const pad = subs + 2;
  const subW = grid.subWidth;
  const subH = grid.subHeight;
  const x0 = region?.x0 ?? 0, y0 = region?.y0 ?? 0;
  const x1 = region?.x1 ?? subs - 1, y1 = region?.y1 ?? subs - 1;
  let any = false;
  for (let y = y0; y <= y1 + 2; y++) {
    const sy = sy0 + y - 1;
    const row = y * pad;
    const inY = y > y0 && y <= y1 + 1;
    const outY = sy < 0 || sy >= subH;
    for (let x = x0; x <= x1 + 2; x++) {
      const sx = sx0 + x - 1;
      const outside = outY || sx < 0 || sx >= subW;
      const here = reuseSnapshot ? solid[row + x] !== 0 : outside || grid.isBlightSubAt(sx, sy);
      if (!reuseSnapshot) solid[row + x] = here ? 1 : 0;
      if (!any && here && !outside && inY && x > x0 && x <= x1 + 1 && (!include || include(sx, sy))) any = true;
    }
  }
  const size = subs * EDGE_PIXELS_PER_SUB;
  if (!region) out.fill(0);
  else for (let y = y0 * EDGE_PIXELS_PER_SUB; y < (y1 + 1) * EDGE_PIXELS_PER_SUB; y++) {
    out.fill(0, y * size + x0 * EDGE_PIXELS_PER_SUB, y * size + (x1 + 1) * EDGE_PIXELS_PER_SUB);
  }
  if (!any) return 0;
  let count = 0;
  for (let y = y0; y <= y1; y++) {
    const row = (y + 1) * pad;
    const top = y * EDGE_PIXELS_PER_SUB;
    const bottom = top + EDGE_PIXELS_PER_SUB - 1;
    const topRow = top * size;
    const botRow = bottom * size;
    for (let x = x0; x <= x1; x++) {
      const i = row + x + 1;
      if (solid[i] === 0) continue;
      if (include && !include(sx0 + x, sy0 + y)) continue;
      const left = x * EDGE_PIXELS_PER_SUB;
      const right = left + EDGE_PIXELS_PER_SUB - 1;
      // EDGE_PIXELS_PER_SUB === 2: top/bottom/left/right are pairs of adjacent mask pixels.
      if (solid[i - pad] === 0) {
        if (out[topRow + left] === 0) { out[topRow + left] = 1; count++; }
        if (out[topRow + right] === 0) { out[topRow + right] = 1; count++; }
      }
      if (solid[i + pad] === 0) {
        if (out[botRow + left] === 0) { out[botRow + left] = 1; count++; }
        if (out[botRow + right] === 0) { out[botRow + right] = 1; count++; }
      }
      if (solid[i - 1] === 0) {
        if (out[topRow + left] === 0) { out[topRow + left] = 1; count++; }
        if (out[botRow + left] === 0) { out[botRow + left] = 1; count++; }
      }
      if (solid[i + 1] === 0) {
        if (out[topRow + right] === 0) { out[topRow + right] = 1; count++; }
        if (out[botRow + right] === 0) { out[botRow + right] = 1; count++; }
      }
      // Join the two faces around a concave corner. This subcell can be
      // surrounded on all four faces while its diagonal opens into the cavity.
      if (solid[i - pad - 1] === 0 && out[topRow + left] === 0) { out[topRow + left] = 1; count++; }
      if (solid[i - pad + 1] === 0 && out[topRow + right] === 0) { out[topRow + right] = 1; count++; }
      if (solid[i + pad - 1] === 0 && out[botRow + left] === 0) { out[botRow + left] = 1; count++; }
      if (solid[i + pad + 1] === 0 && out[botRow + right] === 0) { out[botRow + right] = 1; count++; }
    }
  }
  return count;
}
