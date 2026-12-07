import { MAT, type PixelWorld } from "./PixelWorld";

/** Inclusive rectangle in chunk coordinates. */
export interface ChunkBounds { x0: number; y0: number; x1: number; y1: number; }

/**
 * Tracks which terrain chunks need re-rendering. Pure bookkeeping (no DOM),
 * so it can be shared by the renderer and unit-tested.
 */
export class TerrainChunks {
  readonly chunkSize: number;
  readonly cols: number;
  readonly rows: number;
  readonly dirty: Uint8Array;
  /** Geometry/classification changed, rather than only HP-dependent artwork. */
  readonly geometryDirty: Uint8Array;
  /** Alpha may change, including HP-only damage to translucent glass. */
  readonly opacityDirty: Uint8Array;
  /** Small artwork tiles retain separated edits inside a chunk's enclosing bounds. */
  readonly paintTileSize = 2;
  readonly paintTileCols: number;
  readonly paintTiles: Uint8Array;
  /** Inclusive local cell bounds of pending artwork edits, including neighboring relief. */
  readonly x0: Uint32Array;
  readonly y0: Uint32Array;
  readonly x1: Uint32Array;
  readonly y1: Uint32Array;
  /** Queue of dirty chunk indices (deduplicated via `dirty`). */
  private queue: number[] = [];

  constructor(world: PixelWorld, chunkSize: number) {
    this.chunkSize = chunkSize;
    this.cols = Math.ceil(world.width / chunkSize);
    this.rows = Math.ceil(world.height / chunkSize);
    this.paintTileCols = Math.ceil(chunkSize / this.paintTileSize);
    this.paintTiles = new Uint8Array(this.cols * this.rows * this.paintTileCols ** 2);
    this.dirty = new Uint8Array(this.cols * this.rows);
    this.x0 = new Uint32Array(this.dirty.length);
    this.y0 = new Uint32Array(this.dirty.length);
    this.x1 = new Uint32Array(this.dirty.length);
    this.y1 = new Uint32Array(this.dirty.length);
    this.geometryDirty = new Uint8Array(this.dirty.length);
    this.opacityDirty = new Uint8Array(this.dirty.length);
    world.addListener((cx, cy, kind, sx, sy) => {
      const geometry = kind !== "damaged";
      const opacity = geometry || world.mat[cy * world.width + cx] === MAT.glass;
      if (sx === undefined || sy === undefined) this.markCell(cx, cy, geometry, opacity);
      else {
        // Edge masks still need all eight coarse neighbors. Albedo relief only
        // reads face-sharing fine cells: the parent and at most two neighbors.
        this.markAround(cx, cy, geometry, opacity, false);
        this.markChunkAt(cx, cy, false, false);
        if (geometry) {
          this.markChunkAt(cx + (sx % 2 ? 1 : -1), cy, false, false);
          this.markChunkAt(cx, cy + (sy % 2 ? 1 : -1), false, false);
        }
      }
    });
  }

  markAll(): void {
    this.queue.length = 0;
    this.dirty.fill(0);
    this.markRegion({ x0: 0, y0: 0, x1: this.cols - 1, y1: this.rows - 1 });
  }

  /** Invalidate complete chunks after bulk writes that bypass cell listeners. */
  markRegion(region: ChunkBounds): void {
    const tileCount = this.paintTileCols ** 2;
    for (let y = region.y0; y <= region.y1; y++) for (let x = region.x0; x <= region.x1; x++) {
      const i = y * this.cols + x;
      this.paintTiles.fill(1, i * tileCount, (i + 1) * tileCount);
      if (!this.dirty[i]) this.queue.push(i);
      this.dirty[i] = this.geometryDirty[i] = this.opacityDirty[i] = 1;
      this.x0[i] = this.y0[i] = 0;
      this.x1[i] = this.y1[i] = this.chunkSize - 1;
    }
  }

  /** Edge masks read all eight neighbors, including across diagonal chunk boundaries. */
  markCell(cx: number, cy: number, geometry = true, opacity = geometry): void {
    this.markAround(cx, cy, geometry, opacity, true);
  }

  /** Merge the edit's 3×3 footprint once per intersecting chunk. */
  private markAround(cx: number, cy: number, geometry: boolean, opacity: boolean, paint: boolean): void {
    const size = this.chunkSize;
    const x0 = Math.max(0, cx - 1), y0 = Math.max(0, cy - 1);
    const x1 = cx + 1, y1 = cy + 1;
    const left = Math.floor(x0 / size), right = Math.min(this.cols - 1, Math.floor(x1 / size));
    const top = Math.floor(y0 / size), bottom = Math.min(this.rows - 1, Math.floor(y1 / size));
    for (let ky = top; ky <= bottom; ky++) {
      const localY0 = Math.max(0, y0 - ky * size), localY1 = Math.min(size - 1, y1 - ky * size);
      for (let kx = left; kx <= right; kx++) {
        this.markBounds(ky * this.cols + kx, Math.max(0, x0 - kx * size), localY0,
          Math.min(size - 1, x1 - kx * size), localY1, geometry, opacity, paint);
      }
    }
  }

  private markChunkAt(cx: number, cy: number, geometry: boolean, opacity: boolean): void {
    if (cx < 0 || cy < 0) return;
    const kx = Math.floor(cx / this.chunkSize);
    const ky = Math.floor(cy / this.chunkSize);
    if (kx >= this.cols || ky >= this.rows) return;
    const x = cx - kx * this.chunkSize, y = cy - ky * this.chunkSize;
    this.markBounds(ky * this.cols + kx, x, y, x, y, geometry, opacity, true);
  }

  private markBounds(k: number, x0: number, y0: number, x1: number, y1: number,
    geometry: boolean, opacity: boolean, paint: boolean): void {
    if (geometry) this.geometryDirty[k] = 1;
    if (opacity) this.opacityDirty[k] = 1;
    if (paint) {
      const tiles = this.paintTileCols, size = this.paintTileSize;
      const west = Math.floor(x0 / size), east = Math.floor(x1 / size);
      const offset = k * tiles * tiles;
      for (let y = Math.floor(y0 / size); y <= Math.floor(y1 / size); y++) {
        for (let x = west; x <= east; x++) this.paintTiles[offset + y * tiles + x] = 1;
      }
    }
    if (this.dirty[k]) {
      this.x0[k] = Math.min(this.x0[k], x0);
      this.y0[k] = Math.min(this.y0[k], y0);
      this.x1[k] = Math.max(this.x1[k], x1);
      this.y1[k] = Math.max(this.y1[k], y1);
    } else {
      this.x0[k] = x0; this.x1[k] = x1;
      this.y0[k] = y0; this.y1[k] = y1;
      this.dirty[k] = 1;
      this.queue.push(k);
    }
  }

  /** Take dirty chunks in queue order, retaining work outside the requested region. */
  take(budget: number, out: number[], region?: ChunkBounds): number {
    out.length = 0;
    let keep = 0, remainingInRegion = 0;
    for (const k of this.queue) {
      const selected = !region || this.contains(region, k);
      if (out.length < budget && selected) {
        this.dirty[k] = 0;
        out.push(k);
      } else {
        this.queue[keep++] = k;
        if (selected) remainingInRegion++;
      }
    }
    this.queue.length = keep;
    return remainingInRegion;
  }

  private contains(region: ChunkBounds, k: number): boolean {
    const x = k % this.cols;
    const y = Math.floor(k / this.cols);
    return x >= region.x0 && x <= region.x1 && y >= region.y0 && y <= region.y1;
  }

  get pending(): number {
    return this.queue.length;
  }
}
