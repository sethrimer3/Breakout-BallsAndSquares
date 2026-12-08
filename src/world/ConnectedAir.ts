import type { SightQuery, SightSource } from "./FogOfWar";

/** Cached four-connected air on the fine collision grid, never a diagonal shortcut. */
export class ConnectedAir {
  readonly tiles: number[] = [];
  rebuiltLastUpdate = false;
  visitedLastUpdate = 0;
  private readonly visited: Uint32Array;
  private readonly queue: Int32Array;
  private readonly marked: Uint8Array;
  private readonly scale: number;
  private readonly width: number;
  private readonly height: number;
  private stamp = 0;
  private elapsed = 1;
  private readonly hasListener: boolean;
  private terrainDirty = true;
  private lastSeedCount = 0;

  constructor(private world: SightQuery, private tileCells: number) {
    this.scale = world.subSolidAt ? 2 : 1;
    this.width = world.width * this.scale;
    this.height = world.height * this.scale;
    this.visited = new Uint32Array(this.width * this.height);
    this.queue = new Int32Array(this.visited.length);
    this.marked = new Uint8Array(Math.ceil(world.width / tileCells) * Math.ceil(world.height / tileCells));
    this.hasListener = typeof world.addListener === "function";
    if (this.hasListener) {
      world.addListener!((_, __, kind) => {
        if (kind !== "damaged") this.terrainDirty = true;
      });
    }
  }

  reset(): void {
    this.tiles.length = 0;
    this.elapsed = 1;
    this.terrainDirty = true;
    this.lastSeedCount = 0;
  }

  update(dt: number, sources: readonly SightSource[]): readonly number[] {
    this.rebuiltLastUpdate = false;
    this.visitedLastUpdate = 0;
    this.elapsed += dt;
    let seedCount = 0;
    for (let i = 0; i < sources.length; i++) if (sources[i].airSeed) seedCount++;
    if (seedCount === 0) { this.reset(); return this.tiles; }
    // Refresh frequently enough for opening doors, breaking rubble and regrowth,
    // without flooding a potentially huge component once per soldier per frame.
    if (this.elapsed < 0.2) return this.tiles;
    this.elapsed = 0;
    // Skip re-flooding when terrain hasn't changed and every seed is still
    // inside the already-flooded component.
    if (this.hasListener && !this.terrainDirty && this.stamp > 0 && seedCount === this.lastSeedCount) {
      let allInside = true;
      for (let k = 0; k < sources.length; k++) {
        const s = sources[k];
        if (!s.airSeed) continue;
        const x = Math.floor(s.x / this.world.cellSize * this.scale);
        const y = Math.floor(s.y / this.world.cellSize * this.scale);
        if (x < 0 || y < 0 || x >= this.width || y >= this.height || this.visited[y * this.width + x] !== this.stamp) {
          allInside = false;
          break;
        }
      }
      if (allInside) return this.tiles;
    }
    this.terrainDirty = false;
    this.lastSeedCount = seedCount;
    this.tiles.length = 0;
    this.marked.fill(0);
    if (++this.stamp === 0xffffffff) { this.visited.fill(0); this.stamp = 1; }
    const { width, height, visited, queue, marked, tiles, stamp, scale, world } = this;
    const tw = Math.ceil(world.width / this.tileCells);
    const fineTile = this.tileCells * scale;
    const invFineTile = 1 / fineTile;
    const wW = world.width;
    const health = world.health;
    const subHealth = world.subHealth;
    const fastSub = Boolean(scale === 2 && health && subHealth && world.subWidth === width && world.subHeight === height);
    let head = 0, tail = 0;
    const isSolid = (x: number, y: number, idx: number): boolean =>
      fastSub
        ? health![(y >> 1) * wW + (x >> 1)] > 0 || subHealth![idx] > 0
        : world.subSolidAt ? world.subSolidAt(x, y) : world.solidAt(x, y);
    const seedScale = scale / world.cellSize;
    for (let k = 0; k < sources.length; k++) {
      const s = sources[k];
      if (!s.airSeed) continue;
      const x = Math.floor(s.x * seedScale);
      const y = Math.floor(s.y * seedScale);
      if ((x >>> 0) >= width || (y >>> 0) >= height) continue;
      const i = y * width + x;
      if (visited[i] === stamp) continue;
      visited[i] = stamp;
      if (!isSolid(x, y, i)) queue[tail++] = i;
    }
    const maxX = width - 1;
    const maxY = height - 1;
    while (head < tail) {
      const i = queue[head++];
      const x = i % width, y = (i - x) / width;
      const tile = ((y * invFineTile) | 0) * tw + ((x * invFineTile) | 0);
      if (!marked[tile]) { marked[tile] = 1; tiles.push(tile); }
      if (x > 0) {
        const ni = i - 1;
        if (visited[ni] !== stamp) { visited[ni] = stamp; if (!isSolid(x - 1, y, ni)) queue[tail++] = ni; }
      }
      if (x < maxX) {
        const ni = i + 1;
        if (visited[ni] !== stamp) { visited[ni] = stamp; if (!isSolid(x + 1, y, ni)) queue[tail++] = ni; }
      }
      if (y > 0) {
        const ni = i - width;
        if (visited[ni] !== stamp) { visited[ni] = stamp; if (!isSolid(x, y - 1, ni)) queue[tail++] = ni; }
      }
      if (y < maxY) {
        const ni = i + width;
        if (visited[ni] !== stamp) { visited[ni] = stamp; if (!isSolid(x, y + 1, ni)) queue[tail++] = ni; }
      }
    }
    this.rebuiltLastUpdate = true;
    this.visitedLastUpdate = tail;
    return this.tiles;
  }
}
