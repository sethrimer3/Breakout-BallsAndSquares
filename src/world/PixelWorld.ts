import type { Soldier } from "../entities/Soldier";
import { blockHealthForTier, FACILITY, GROWTH, maxHealthForDistance, TERRAIN, tierHealth, tierWallHealth, wallHealthForZone, zoneForDepth } from "../config";
import { nearestSector, SECTOR_CELLS, sectorZone } from "./labMap";
import type { SolidQuery } from "../core/gridRaycast";
import type { LabLayout } from "./WorldGenerator";
import { coreCellMaxHealth, generatorCellHealth } from "./GeneratorTiers";

export interface BlightCore {
  id: number;
  roomId: number;
  /** Stable identity for a generator inside an Infiltrate milestone vault. */
  milestone?: string;
  zone: 0 | 1 | 2;
  /** Top-left cell coordinates of the 2×2 blight core. */
  cx: number;
  cy: number;
  /** Indices of the 4 normal cells (or fewer if clipped) belonging to this core. */
  cells: number[];
  alive: boolean;
  /** Edge length in cells: 2 for a room's Blight Core, 1 for a small generator in a glass tank. */
  size: 1 | 2;
  /**
   * Generator level: the block tier it was found at (set lazily from the zone,
   * see world/GeneratorTiers). A tougher colony raises it by taking it over.
   */
  level?: number;
  /** Level a running takeover is raising this generator to. */
  convertTo?: number;
  /** Takeover progress, 0..1 (linear; see `conversionProgress`). */
  convert?: number;
}

/** Special block materials (`world.mat`). */
export const MAT = {
  none: 0,
  /** See-through containment glass; one break shatters every orthogonally touching pane. */
  glass: 1,
  /** Blast door; opens when shot by a squad holding its tier's keycard. */
  door: 2,
  /** A seam of crystal in a lab wall (tier 2 orange, tier 3 green); breaks like an ordinary block. */
  crystal: 3,
} as const;

/** Kinds of 50% sub-pixels (`world.subKind`). */
export const SUB = {
  blight: 0,
  rubble: 1,
  /** Lab equipment: machine casing. */
  metal: 2,
  /** Lab equipment: pipework and vents. */
  pipe: 3,
  /** Lab equipment: screens. */
  screen: 4,
  /** Lab equipment: a tiny blinking status light (tint bits 6-7 = color, 0-5 = rhythm). */
  led: 5,
  /** Mystery machine: a slowly pulsing energy core (tint bits 6-7 = color). */
  core: 6,
  /** Smashed, scorched equipment casing in overrun rooms. */
  wreck: 7,
} as const;

/** True for a half-size decor kind (lab equipment), which breaks more easily than rubble or blight. */
export function isDecorSub(kind: number): boolean {
  return kind >= SUB.metal;
}

/** How a room light behaves. */
export const LIGHT_KIND = {
  /** Bright, steady clinical panel in a pristine area. */
  bright: 0,
  /** Dimmer, warmer panel in a worn area. */
  dim: 1,
  /** A failing tube that sputters on and off. */
  flicker: 2,
  /** Pink glow thrown by a living Blight Core over its overrun room. */
  blight: 3,
  /** Even wash over a whole pristine room or hallway (no panel of its own). */
  wash: 4,
} as const;

export interface RoomLight {
  /** Recessed wall fixture, facing the adjacent hallway air. */
  wallFace?: "north" | "south" | "east" | "west";
  /** Shot-out ceiling fixtures stay dark until the next world generation. */
  destroyed?: boolean;
  kind: (typeof LIGHT_KIND)[keyof typeof LIGHT_KIND];
  /** Panel bounds in cells (inclusive); for a wash or blight glow, the area lit. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Light never spills past this inclusive cell rectangle (the room or hallway interior). */
  cx0: number;
  cy0: number;
  cx1: number;
  cy1: number;
  /** Per-light random phase (0..1) for flicker timing. */
  phase: number;
  /** For a blight glow: the Blight Core id that powers it. */
  coreId?: number;
}

/** Emit just outside a wall face so the wall cannot occlude its own fixture. */
export function roomLightPosition(l: RoomLight, cs: number): { x: number; y: number } {
  const x = (l.x0 + l.x1 + 1) / 2, y = (l.y0 + l.y1 + 1) / 2;
  return {
    x: (x + (l.wallFace === "east" ? .501 : l.wallFace === "west" ? -.501 : 0)) * cs,
    y: (y + (l.wallFace === "south" ? .501 : l.wallFace === "north" ? -.501 : 0)) * cs,
  };
}

export interface Door {
  id: number;
  /** Keycard tier that opens it (the tier of the room it seals). */
  tier: number;
  /**
   * A world gate: a huge door on the lab's edge. It never breaks; only the
   * keycard opens it. `to` is the world beyond (0 = sealed for good).
   */
  gate?: { to: number; side: "east" | "west" | "north" | "south" };
  /** An Infiltrate access bulkhead: keeps its own tier instead of the terrain's. */
  access?: boolean;
  cells: number[];
  open: boolean;
  /** Inclusive cell bounds. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Where a dormant sentry turret sits, in world units, and the room it guards (inclusive cells). */
export interface SentrySpot {
  x: number;
  y: number;
  zone: 0 | 1 | 2;
  rx0: number;
  ry0: number;
  rx1: number;
  ry1: number;
}

/** A creature floating in a glass tank, released when the tank breaks. */
export interface SpecimenSpot {
  /** Cell of the tank's hollow center. */
  cx: number;
  cy: number;
  zone: 0 | 1 | 2;
}

export type CellChangeKind = "damaged" | "destroyed" | "grown" | "set";

/** Optional fine-grid coordinates identify a change confined to one subcell. */
export type CellListener = (cx: number, cy: number, kind: CellChangeKind, sx?: number, sy?: number) => void;
export type DestroyListener = (cx: number, cy: number, isSub: boolean, sx: number, sy: number) => void;

export interface WorldDims {
  width: number;
  height: number;
  cellSize: number;
  roomSize: number;
}

/**
 * Typed-array pixel terrain with dual-resolution support:
 * - Normal grid (`width × height`, edge `cellSize`): `health[i] > 0` means solid normal pixel.
 * - Sub-grid (`subWidth × subHeight`, edge `subCellSize = cellSize / 2`, 4 subcells per normal cell):
 *   `subHealth[si] > 0` means a 50%-smaller pink blight pixel occupying that subcell when the parent
 *   normal cell is empty (`health[i] === 0`).
 * Cells outside the world are solid and indestructible (the world border).
 */
export class PixelWorld implements SolidQuery {
  startingTube: { x0: number; y0: number; x1: number; y1: number; coreId: number } | null = null;
  readonly width: number;
  readonly height: number;
  readonly cellSize: number;
  readonly subWidth: number;
  readonly subHeight: number;
  readonly subCellSize: number;
  readonly roomSize: number;
  /** Center cell coordinates. */
  readonly centerX: number;
  readonly centerY: number;
  /**
   * Cell that distance and depth count from: the world center for small test
   * worlds, the starting sector's landing spot in a hand-made lab world.
   */
  originX: number;
  originY: number;
  /** Tier of a lab world's first band minus one (zone 1: 0, zone 2: 3). */
  tierBase = 0;
  /**
   * Infiltrate mode: the block tier (1..11) of every cell, painted by the
   * streaming generator. When set it overrides lab sectors and depth bands.
   */
  tierMap: Uint8Array | null = null;
  /** Ambient light color override (Infiltrate's corridor is a little less pitch black). */
  ambientRgb: readonly [number, number, number] | null = null;
  /** Inclusive bounds of the starting room, in cells. */
  roomX0: number;
  roomY0: number;
  roomX1: number;
  roomY1: number;

  readonly health: Uint32Array;
  /** Per-cell color variation seed (0..255). */
  readonly tint: Uint8Array;
  /**
   * Per-cell wall material flag:
   * 0 = normal fill of the cell's own zone
   * 1 = lab wall made of Zone 2 material (in Zone 1)
   * 2 = lab wall made of Zone 3 material (in Zone 2)
   * 3 = lab wall made of Reinforced Wall material (in Zone 3)
   */
  readonly wall: Uint8Array;
  /** Per-cell lab set dressing (`DECOR` in LabDetails.ts). Purely cosmetic. */
  readonly decor: Uint8Array;
  /** Per-cell Blight Core id (`0` = not a core cell, `id >= 1` = belongs to `blightCores[id - 1]`). */
  readonly coreId: Uint8Array;
  /** Per-cell Blight flag (`1` = block generated/replicated by Blight or overrun with Blight). */
  readonly blight: Uint8Array;
  /** Permanent perimeter layer: 0 = playable, 1..3 = wall, 255 = black void. */
  readonly boundary: Uint8Array;
  boundaryRevision = 0;
  boundaryStone = false;
  boundaryThickness = 3;
  /** Per-cell special material (`MAT`). */
  readonly mat: Uint8Array;
  /**
   * Armored cells (late-world bulkheads): Arsenal Calibration does not multiply
   * damage against them, and only they take the Siege Drill's bonus.
   */
  readonly armored: Uint8Array;
  /** Arsenal Calibration: multiplier on squad (`byPlayer`) damage against unarmored terrain. */
  playerDamageMult = 1;
  damageAuraSoldier: Soldier | null = null;

  auraDamageMultiplier(x: number, y: number): number {
    const soldier = this.damageAuraSoldier;
    if (!soldier?.alive) return 1;
    const dx = soldier.x - x;
    const dy = soldier.y - y;
    const radius = soldier.auraRadiusCells * this.cellSize;
    return dx * dx + dy * dy <= radius * radius ? 1 + soldier.auraDamageBonus : 1;
  }
  /** Squad hits roll between these multiples of their damage (1..1 = no roll; the game sets DAMAGE_ROLL). */
  damageRollMin = 1;
  damageRollMax = 1;
  private rollSeed = 0x9e3779b9;
  /** Glass weakened by sustained overdrive contact; independent of HP. */
  readonly glassCracked: Uint8Array;
  /** Per-cell door id (`0` = none, `id >= 1` = `doors[id - 1]`). */
  readonly doorId: Uint16Array;
  /** Per-subcell kind (`SUB`): pink blight or collapsed rubble. */
  readonly subKind: Uint8Array;

  /**
   * 50%-smaller sub-pixel grid (4 subcells fit inside 1 normal cell).
   * `subHealth[sy * subWidth + sx]` > 0 when a small pink blight pixel occupies `(sx, sy)`.
   */
  readonly subHealth: Uint32Array;
  readonly subTint: Uint8Array;

  /** Active/destroyed Blight Cores (each 2×2 normal cells) located inside blight-overrun rooms. */
  blightCores: BlightCore[] = [];
  /** Procedurally generated lab rooms & corridors from the most recent `generateWorld` call. */
  labLayout: LabLayout | null = null;
  /** Blast doors between rooms and hallways. */
  doors: Door[] = [];
  /** Light panels and room glows, drawn into the lightmap (see TerrainRenderer.drawRoomLight). */
  roomLights: RoomLight[] = [];
  /** Dormant sentry turret positions from generation. */
  sentrySpots: SentrySpot[] = [];
  /** Placeholders for special upgrades (not collectable yet), from the lab world's definition. */
  upgradeSpots: { id: string; cx: number; cy: number; sector: number }[] = [];
  /** Glass tanks holding a specimen instead of a small generator. */
  specimenSpots: SpecimenSpot[] = [];
  /** Highest keycard tier the squad holds (0 = none). */
  keycardTier = 0;
  /**
   * Called when a closed door cell is hit. Return true when the hit opens the
   * door instead of damaging it (see DoorSystem).
   */
  onDoorHit: ((door: Door) => boolean) | null = null;

  /** Fine-gridSolidQuery view for `gridRaycast` at `subCellSize` resolution. */
  readonly subSolidQuery: SolidQuery;

  // Keep half-point hits without widening the dense terrain health arrays.
  private readonly fractionalDamage = new Map<number, number>();

  clearFractionalDamage(): void {
    this.fractionalDamage.clear();
  }

  private damageWithRemainder(key: number, amount: number): number {
    const total = amount + (this.fractionalDamage.get(key) ?? 0);
    const whole = Math.floor(total + 1e-8);
    const fraction = total - whole;
    if (fraction > 1e-8) this.fractionalDamage.set(key, fraction);
    else this.fractionalDamage.delete(key);
    return whole;
  }

  private listeners: CellListener[] = [];
  private destroyListeners: DestroyListener[] = [];
  private damageListeners: ((x: number, y: number, amount: number, sub: boolean, dx: number, dy: number) => void)[] = [];

  /** Actual HP lost to a player attack on a surviving full/half-size block. */
  addDamageListener(fn: (x: number, y: number, amount: number, sub: boolean, dx: number, dy: number) => void): void {
    this.damageListeners.push(fn);
  }

  private emitDamage(x: number, y: number, amount: number, sub: boolean, dx: number, dy: number): void {
    for (const listener of this.damageListeners) listener(x, y, amount, sub, dx, dy);
  }

  setGlassCracked(cx: number, cy: number, cracked: boolean): void {
    if (!this.inBounds(cx, cy)) return;
    const i = cy * this.width + cx, value = cracked ? 1 : 0;
    if (this.glassCracked[i] === value) return;
    this.glassCracked[i] = value;
    this.emit(cx, cy, "damaged");
  }

  addDestroyListener(fn: DestroyListener): void {
    this.destroyListeners.push(fn);
  }

  private emitDestroy(cx: number, cy: number, isSub: boolean, sx: number, sy: number): void {
    for (let i = 0; i < this.destroyListeners.length; i++) {
      this.destroyListeners[i](cx, cy, isSub, sx, sy);
    }
  }

  constructor(dims: WorldDims) {
    this.width = dims.width;
    this.height = dims.height;
    this.cellSize = dims.cellSize;
    this.subWidth = dims.width * 2;
    this.subHeight = dims.height * 2;
    this.subCellSize = dims.cellSize / 2;
    this.roomSize = dims.roomSize;
    this.centerX = Math.floor(dims.width / 2);
    this.centerY = Math.floor(dims.height / 2);
    this.originX = this.centerX;
    this.originY = this.centerY;
    const half = Math.floor(dims.roomSize / 2);
    this.roomX0 = this.centerX - half;
    this.roomY0 = this.centerY - half;
    this.roomX1 = this.roomX0 + dims.roomSize - 1;
    this.roomY1 = this.roomY0 + dims.roomSize - 1;
    this.health = new Uint32Array(dims.width * dims.height);
    this.tint = new Uint8Array(dims.width * dims.height);
    this.wall = new Uint8Array(dims.width * dims.height);
    this.decor = new Uint8Array(dims.width * dims.height);
    this.coreId = new Uint8Array(dims.width * dims.height);
    this.blight = new Uint8Array(dims.width * dims.height);
    this.glassCracked = new Uint8Array(dims.width * dims.height);
    this.boundary = new Uint8Array(dims.width * dims.height);
    this.mat = new Uint8Array(dims.width * dims.height);
    this.armored = new Uint8Array(dims.width * dims.height);
    this.doorId = new Uint16Array(dims.width * dims.height);
    this.subKind = new Uint8Array(dims.width * 2 * dims.height * 2);
    this.subHealth = new Uint32Array(this.subWidth * this.subHeight);
    this.subTint = new Uint8Array(this.subWidth * this.subHeight);
    this.subSolidQuery = {
      solidAt: (sx: number, sy: number) => this.subSolidAt(sx, sy),
    };
  }

  /**
   * Move the starting room (where squads deploy and the spawn slab is drawn) to
   * be centered on cell `(cx, cy)`. Depth and tiers still count from the world
   * center. Call before `generateWorld`, which carves the room.
   */
  setStartRoom(cx: number, cy: number): void {
    const half = Math.floor(this.roomSize / 2);
    this.roomX0 = Math.max(1, Math.min(this.width - this.roomSize - 1, cx - half));
    this.roomY0 = Math.max(1, Math.min(this.height - this.roomSize - 1, cy - half));
    this.roomX1 = this.roomX0 + this.roomSize - 1;
    this.roomY1 = this.roomY0 + this.roomSize - 1;
  }

  get worldWidth(): number {
    return this.width * this.cellSize;
  }

  get worldHeight(): number {
    return this.height * this.cellSize;
  }

  /** World-space center of the starting room. */
  get roomCenterX(): number {
    return ((this.roomX0 + this.roomX1 + 1) / 2) * this.cellSize;
  }

  get roomCenterY(): number {
    return ((this.roomY0 + this.roomY1 + 1) / 2) * this.cellSize;
  }

  addListener(fn: CellListener): void {
    this.listeners.push(fn);
  }

  inBounds(cx: number, cy: number): boolean {
    return cx >= 0 && cy >= 0 && cx < this.width && cy < this.height;
  }

  subInBounds(sx: number, sy: number): boolean {
    return sx >= 0 && sy >= 0 && sx < this.subWidth && sy < this.subHeight;
  }

  solidAt(cx: number, cy: number): boolean {
    if (cx < 0 || cy < 0 || cx >= this.width || cy >= this.height) return true;
    return this.health[cy * this.width + cx] > 0;
  }

  /**
   * True if the 50% sub-pixel at `(sx, sy)` is solid — either because its parent
   * normal cell `(sx >> 1, sy >> 1)` is solid OR because a small pink blight pixel
   * (`subHealth > 0`) occupies `(sx, sy)`.
   */
  subSolidAt(sx: number, sy: number): boolean {
    if (sx < 0 || sy < 0 || sx >= this.subWidth || sy >= this.subHeight) return true;
    const cx = sx >> 1;
    const cy = sy >> 1;
    if (this.health[cy * this.width + cx] > 0) return true;
    return this.subHealth[sy * this.subWidth + sx] > 0;
  }

  /** True if the normal cell `(cx, cy)` or any of its 4 subcells is solid. */
  anySolidInCell(cx: number, cy: number): boolean {
    if (cx < 0 || cy < 0 || cx >= this.width || cy >= this.height) return true;
    if (this.health[cy * this.width + cx] > 0) return true;
    const sx0 = cx * 2;
    const sy0 = cy * 2;
    const sw = this.subWidth;
    const row0 = sy0 * sw + sx0;
    const row1 = row0 + sw;
    return (
      this.subHealth[row0] > 0 ||
      this.subHealth[row0 + 1] > 0 ||
      this.subHealth[row1] > 0 ||
      this.subHealth[row1 + 1] > 0
    );
  }

  /** Chebyshev distance of a cell from the origin (the world's start). */
  distanceOf(cx: number, cy: number): number {
    return Math.max(Math.abs(cx - this.originX), Math.abs(cy - this.originY));
  }

  /**
   * Tier band (0..2) of a cell within this world. In a lab world it is the
   * band of the cell's sector (rising with distance from the start sector);
   * elsewhere it follows depth from the center.
   */
  zoneAt(cx: number, cy: number): 0 | 1 | 2 {
    if (this.tierMap) return ((this.fillTierAt(cx, cy) - 1) % 3) as 0 | 1 | 2;
    const frame = this.labLayout?.frame;
    if (frame) return sectorZone(frame.def, nearestSector(frame, cx, cy));
    return zoneForDepth(this.depthOf(cx, cy));
  }

  /** Terrain tier (1..11) of an ordinary block at a cell. */
  fillTierAt(cx: number, cy: number): number {
    if (this.tierMap) {
      const x = Math.max(0, Math.min(this.width - 1, cx)), y = Math.max(0, Math.min(this.height - 1, cy));
      return this.tierMap[y * this.width + x] || 1;
    }
    return this.tierBase + this.zoneAt(cx, cy) + 1;
  }

  /** The starter lab's structural walls share the surrounding block tier. */
  wallTierAt(cx: number, cy: number): number {
    if (this.labLayout?.frame?.def.id === 1) return this.fillTierAt(cx, cy);
    return this.tierBase + this.wall[cy * this.width + cx] + 1;
  }

  /**
   * How far (0..1) a cell sits through its tier band, measured in sectors
   * from the start sector, so blocks toughen toward the band's far edge.
   */
  tierProgress(cx: number, cy: number): number {
    const frame = this.labLayout?.frame;
    if (!frame) return 0;
    const def = frame.def;
    const sc = def.start % def.sectors;
    const sr = (def.start - sc) / def.sectors;
    const fx = (cx - frame.x0) / SECTOR_CELLS - (sc + 0.5);
    const fy = (cy - frame.y0) / SECTOR_CELLS - (sr + 0.5);
    const d = Math.max(Math.abs(fx), Math.abs(fy)) + 0.5;
    const zone = sectorZone(def, nearestSector(frame, cx, cy));
    const lo = zone === 0 ? 0 : def.bands[zone - 1];
    const hi = zone === 2 ? Math.max(lo + 1, def.sectors) : def.bands[zone];
    return Math.max(0, Math.min(1, (d - lo) / Math.max(1, hi - lo)));
  }

  /** Health of an ordinary block at a cell (no walls, doors or special materials). */
  blockHealthAt(cx: number, cy: number): number {
    if (this.tierMap) return tierHealth(this.fillTierAt(cx, cy));
    if (this.labLayout?.frame) return tierHealth(this.fillTierAt(cx, cy), this.tierProgress(cx, cy));
    return maxHealthForDistance(this.distanceOf(cx, cy));
  }

  /** Depth beyond the starting room (0 inside / at the room edge). */
  depthOf(cx: number, cy: number): number {
    return Math.max(0, this.distanceOf(cx, cy) - Math.floor(this.roomSize / 2));
  }

  maxHealthAt(cx: number, cy: number): number {
    const inBounds = this.inBounds(cx, cy);
    if (inBounds && this.boundary[cy * this.width + cx]) return 65535;
    if (this.tierMap) {
      const tier = this.fillTierAt(cx, cy);
      const i = cy * this.width + cx;
      const base = tierHealth(tier);
      if (inBounds && this.mat[i] === MAT.glass) return Math.max(1, Math.ceil(base * FACILITY.glassHealthMult));
      if (inBounds && this.coreId[i]) return generatorCellHealth(tier);
      return base;
    }
    if (this.labLayout?.frame) return this.labMaxHealthAt(cx, cy);
    const dist = this.distanceOf(cx, cy);
    if (inBounds) {
      const i = cy * this.width + cx;
      const m = this.mat[i];
      if (m === MAT.door) {
        const door = this.doors[this.doorId[i] - 1];
        // Doors break like ordinary blocks of their tier; a keycard just opens them in one hit.
        return blockHealthForTier(door ? (Math.max(1, Math.min(3, door.tier)) as 1 | 2 | 3) : 1, dist);
      }
      if (m === MAT.crystal) {
        const z = Math.min(2, Math.max(0, this.wall[i] - 1));
        return blockHealthForTier((z + 1) as 1 | 2 | 3, dist);
      }
      if (m === MAT.glass) {
        return Math.max(1, Math.ceil(maxHealthForDistance(dist) * FACILITY.glassHealthMult));
      }
      const w = this.wall[i];
      if (w > 0) {
        const z = Math.min(2, Math.max(0, w - 1)) as 0 | 1 | 2;
        return wallHealthForZone(z, dist);
      }
      if (this.coreId[i] > 0) {
        return Math.min(TERRAIN.maxHealthCap, maxHealthAtCore(dist));
      }
    }
    return maxHealthForDistance(dist);
  }

  /** `maxHealthAt` in a hand-made lab world: by the sector's tier, not raw distance. */
  private labMaxHealthAt(cx: number, cy: number): number {
    const t = this.tierProgress(cx, cy);
    const fill = this.fillTierAt(cx, cy);
    if (this.inBounds(cx, cy)) {
      const i = cy * this.width + cx;
      const m = this.mat[i];
      if (m === MAT.door) {
        const door = this.doors[this.doorId[i] - 1];
        return tierHealth(door ? door.tier : fill, t);
      }
      if (m === MAT.crystal) return tierHealth(this.tierBase + Math.max(1, this.wall[i]), t);
      if (m === MAT.glass) return Math.max(1, Math.ceil(tierHealth(fill, t) * FACILITY.glassHealthMult));
      const w = this.wall[i];
      if (w > 0) return this.labLayout?.frame?.def.id === 1
        ? tierHealth(fill, t) : tierWallHealth(this.tierBase + w, t);
      if (this.coreId[i] > 0) {
        const core = this.blightCores[this.coreId[i] - 1];
        return core ? coreCellMaxHealth(this, core) : generatorCellHealth(fill);
      }
    }
    return tierHealth(fill, t);
  }

  /**
   * Max health for a half-size sub-pixel at `(sx, sy)`: about a quarter of a
   * full-size block there, and half that again for lab decor.
   */
  maxSubHealthAt(sx: number, sy: number): number {
    let mult = FACILITY.subHealthMult;
    if (this.subInBounds(sx, sy) && isDecorSub(this.subKind[sy * this.subWidth + sx])) mult *= FACILITY.decorHealthMult;
    return Math.max(1, Math.round(this.blockHealthAt(sx >> 1, sy >> 1) * mult));
  }

  /**
   * Directly set a normal cell's health (used by generation and growth).
   * Also clears any subcells inside `(cx, cy)`. Fires listeners unless `silent`.
   */
  setCell(cx: number, cy: number, hp: number, kind: CellChangeKind = "set", silent = false): void {
    if (!this.inBounds(cx, cy)) return;
    const idx = cy * this.width + cx;
    if (this.boundary[idx]) return;
    this.fractionalDamage.delete(idx);
    this.health[idx] = hp;
    if (hp === 0 || kind === "grown") this.glassCracked[idx] = 0;
    if (kind === "grown") {
      this.blight[idx] = 1;
      // Blight replaces whatever material was here.
      this.mat[idx] = MAT.none;
      this.doorId[idx] = 0;
    } else if (hp === 0) {
      this.blight[idx] = 0;
    }
    const sx0 = cx * 2;
    const sy0 = cy * 2;
    const sw = this.subWidth;
    const row0 = sy0 * sw + sx0;
    const row1 = row0 + sw;
    if (this.fractionalDamage.size > 0) {
      this.fractionalDamage.delete(~row0);
      this.fractionalDamage.delete(~(row0 + 1));
      this.fractionalDamage.delete(~row1);
      this.fractionalDamage.delete(~(row1 + 1));
    }
    this.subHealth[row0] = 0;
    this.subHealth[row0 + 1] = 0;
    this.subHealth[row1] = 0;
    this.subHealth[row1 + 1] = 0;
    if (!silent) {
      this.emit(cx, cy, kind);
      if (kind === "destroyed") this.emitDestroy(cx, cy, false, cx * 2, cy * 2);
    }
  }

  /**
   * Directly set a 50% subcell's health (pink blight pixel).
   * Fires listeners on the parent normal cell `(sx >> 1, sy >> 1)` unless `silent`.
   */
  setSubCell(sx: number, sy: number, hp: number, kind: CellChangeKind = "grown", silent = false): void {
    if (!this.subInBounds(sx, sy)) return;
    if (this.boundary[(sy >> 1) * this.width + (sx >> 1)]) return;
    const si = sy * this.subWidth + sx;
    this.fractionalDamage.delete(~si);
    this.subHealth[si] = hp;
    if (kind === "grown") this.subKind[si] = SUB.blight;
    if (!silent) this.emit(sx >> 1, sy >> 1, kind, sx, sy);
  }

  /**
   * True if normal cell `(cx, cy)` is a Blight block (Blight Core, grown blight,
   * blight decor, or contains pink sub-pixel blight).
   */
  isBlightAt(cx: number, cy: number): boolean {
    if (!this.inBounds(cx, cy)) return false;
    const i = cy * this.width + cx;
    if (this.health[i] > 0) {
      if (this.coreId[i] > 0 || this.blight[i] > 0) return true;
      const d = this.decor[i];
      if (d === 4 || (d >= 18 && d <= 21)) return true;
    }
    const sx0 = cx * 2;
    const sy0 = cy * 2;
    const sw = this.subWidth;
    const row0 = sy0 * sw + sx0;
    const row1 = row0 + sw;
    return this.isPinkSub(row0) || this.isPinkSub(row0 + 1) || this.isPinkSub(row1) || this.isPinkSub(row1 + 1);
  }

  /** True if subcell index `si` holds a pink blight sub-pixel (not rubble). */
  isPinkSub(si: number): boolean {
    return this.subHealth[si] > 0 && this.subKind[si] === SUB.blight;
  }

  /** True if subcell index `si` holds a rubble sub-pixel. */
  isRubbleSub(si: number): boolean {
    return this.subHealth[si] > 0 && this.subKind[si] === SUB.rubble;
  }

  /**
   * True if subcell `(sx, sy)` is a Blight block (either because its parent normal cell
   * is a solid Blight block or because `(sx, sy)` has pink sub-blight).
   */
  isBlightSubAt(sx: number, sy: number): boolean {
    if (!this.subInBounds(sx, sy)) return false;
    const cx = sx >> 1;
    const cy = sy >> 1;
    const i = cy * this.width + cx;
    if (this.health[i] > 0) {
      return this.isBlightAt(cx, cy);
    }
    return this.isPinkSub(sy * this.subWidth + sx);
  }

  /**
   * Apply damage to a normal cell `(cx, cy)`. If the normal cell is empty (`hp === 0`)
   * and any of its 4 subcells are solid, damages those subcells instead.
   * Returns 0 if nothing happened, 1 if damaged, 2 if destroyed.
   * `byPlayer` marks a hit the squad dealt itself (see `damageSub`).
   */
  /** Squad damage after Arsenal Calibration; armored cells and non-squad damage are unscaled. */
  private scaled(i: number, amount: number, byPlayer: boolean, preserveFraction = false): number {
    if (!byPlayer || (i >= 0 && this.armored[i])) return amount;
    let mult = this.playerDamageMult;
    if (this.damageRollMax > this.damageRollMin) mult *= this.damageRollMin + (this.damageRollMax - this.damageRollMin) * this.nextRoll();
    else mult *= this.damageRollMin;
    if (mult === 1) return amount;
    return preserveFraction ? amount * mult : Math.max(1, Math.round(amount * mult));
  }

  /**
   * Squad damage against a Blight creature that follows Blight-block rules
   * (Blight Wardens): rolled and scaled by Arsenal Calibration.
   */
  squadBlightDamage(amount: number): number {
    return this.scaled(-1, amount, true);
  }

  /** Cheap xorshift for damage rolls, 0..1. */
  private nextRoll(): number {
    let x = this.rollSeed;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.rollSeed = x >>> 0;
    return this.rollSeed / 4294967296;
  }

  /**
   * The Siege Drill's bonus against cell `(cx, cy)`: full against armored
   * bulkheads, nothing against ordinary terrain (Calibration covers that).
   */
  breachBonus(cx: number, cy: number, bonus: number): number {
    if (bonus === 0 || !this.inBounds(cx, cy)) return 0;
    return this.armored[cy * this.width + cx] ? bonus : 0;
  }

  /** `breachBonus` for half-size sub-cell `(sx, sy)`. */
  breachBonusSub(sx: number, sy: number, bonus: number): number {
    return this.breachBonus(sx >> 1, sy >> 1, bonus);
  }

  damage(cx: number, cy: number, amount: number, byPlayer = false, attackDx = 0, attackDy = -1, preserveFraction = false): 0 | 1 | 2 {
    if (!this.inBounds(cx, cy)) return 0;
    const i = cy * this.width + cx;
    if (this.boundary[i]) return 0;
    const hp = this.health[i];
    if (hp === 0) {
      // Check if any subcell in this normal cell is occupied.
      const sx0 = cx * 2;
      const sy0 = cy * 2;
      let bestRes: 0 | 1 | 2 = 0;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const r = this.damageSub(sx0 + dx, sy0 + dy, amount, byPlayer, attackDx, attackDy, preserveFraction);
          if (r > bestRes) bestRes = r;
        }
      }
      return bestRes;
    }
    if (this.mat[i] === MAT.door) {
      const door = this.doors[this.doorId[i] - 1];
      if (door && !door.open && (this.onDoorHit?.(door) || door.gate)) {
        // Opened by a keycard, or a world gate shrugging off the hit.
        this.emit(cx, cy, "damaged");
        return 1;
      }
    }
    const aura = byPlayer && this.damageAuraSoldier ? this.auraDamageMultiplier((cx + 0.5) * this.cellSize, (cy + 0.5) * this.cellSize) : 1;
    const exact = preserveFraction || aura !== 1;
    const damage = this.scaled(i, amount, byPlayer, preserveFraction) * aura;
    const next = Math.max(0, hp - (exact ? this.damageWithRemainder(i, damage) : damage));
    if (exact && next === hp) return 1;
    this.health[i] = next;
    if (next === 0) {
      this.fractionalDamage.delete(i);
      this.blight[i] = 0;
      this.emit(cx, cy, "destroyed");
      this.emitDestroy(cx, cy, false, cx * 2, cy * 2);
      return 2;
    }
    if (byPlayer && this.health[i] > 0 && this.health[i] < hp) {
      this.emitDamage((cx + 0.5) * this.cellSize, (cy + 0.5) * this.cellSize, hp - this.health[i], false, attackDx, attackDy);
    }
    this.emit(cx, cy, "damaged");
    return 1;
  }

  /**
   * Apply damage at subcell coordinates `(sx, sy)`.
   * If the parent normal cell `(sx >> 1, sy >> 1)` is solid, damages the parent normal cell.
   * Otherwise damages the 50% subcell at `(sx, sy)`.
   * Destroyed non-Blight subcells trigger `onSubBreakPush` to push nearby 0.5 pixels away.
   */
  damageSub(sx: number, sy: number, amount: number, byPlayer = false, attackDx = 0, attackDy = -1, preserveFraction = false): 0 | 1 | 2 {
    if (!this.subInBounds(sx, sy)) return 0;
    const cx = sx >> 1;
    const cy = sy >> 1;
    const i = cy * this.width + cx;
    if (this.health[i] > 0) {
      return this.damage(cx, cy, amount, byPlayer, attackDx, attackDy, preserveFraction);
    }
    const si = sy * this.subWidth + sx;
    const hp = this.subHealth[si];
    if (hp === 0) return 0;
    const aura = byPlayer && this.damageAuraSoldier ? this.auraDamageMultiplier((sx + 0.5) * this.subCellSize, (sy + 0.5) * this.subCellSize) : 1;
    const exact = preserveFraction || aura !== 1;
    const damage = this.scaled(i, amount, byPlayer, preserveFraction) * aura;
    const next = Math.max(0, hp - (exact ? this.damageWithRemainder(~si, damage) : damage));
    if (exact && next === hp) return 1;
    this.subHealth[si] = next;
    if (next === 0) {
      this.fractionalDamage.delete(~si);
      const pushes = this.subKind[si] !== SUB.blight;
      this.emit(cx, cy, "destroyed", sx, sy);
      this.emitDestroy(cx, cy, true, sx, sy);
      if (pushes) this.onSubBreakPush?.(sx, sy);
      return 2;
    }
    if (byPlayer && this.subHealth[si] > 0 && this.subHealth[si] < hp) {
      this.emitDamage((sx + 0.5) * this.subCellSize, (sy + 0.5) * this.subCellSize, hp - this.subHealth[si], true, attackDx, attackDy);
    }
    this.emit(cx, cy, "damaged", sx, sy);
    return 1;
  }

  /** Called when a non-Blight 0.5-pixel breaks, to push neighboring 0.5 pixels away with physics. */
  onSubBreakPush: ((sx: number, sy: number) => void) | null = null;

  /** Detach a live subcell from the static grid (without emitting a destruction event) so it can move with physics. */
  detachSub(sx: number, sy: number): void {
    if (!this.subInBounds(sx, sy)) return;
    const si = sy * this.subWidth + sx;
    if (this.subHealth[si] === 0) return;
    this.fractionalDamage.delete(~si);
    this.subHealth[si] = 0;
    this.emit(sx >> 1, sy >> 1, "set", sx, sy);
  }

  /** Place a settled 0.5-pixel back into an empty subcell on the static grid. */
  placeSub(sx: number, sy: number, kind: number, tint: number, hp: number): boolean {
    if (!this.subInBounds(sx, sy) || hp <= 0) return false;
    const cx = sx >> 1;
    const cy = sy >> 1;
    const parent = cy * this.width + cx;
    if (this.health[parent] > 0 || this.boundary[parent]) return false;
    const si = sy * this.subWidth + sx;
    if (this.subHealth[si] > 0) return false;
    this.subKind[si] = kind;
    this.subTint[si] = tint;
    this.fractionalDamage.delete(~si);
    this.subHealth[si] = hp;
    this.emit(cx, cy, "set", sx, sy);
    return true;
  }

  /**
   * Check if destroying cell `(cx, cy)` finished off a Blight Core.
   * Returns the newly destroyed `BlightCore` (once), or `null`.
   */
  checkCoreDestroyedAt(cx: number, cy: number): BlightCore | null {
    if (!this.inBounds(cx, cy)) return null;
    const cid = this.coreId[cy * this.width + cx];
    if (cid === 0) return null;
    const core = this.blightCores[cid - 1];
    if (!core || !core.alive) return null;
    for (let k = 0; k < core.cells.length; k++) {
      if (this.health[core.cells[k]] > 0) return null;
    }
    core.alive = false;
    return core;
  }

  /** Tell listeners a cell was rewritten directly (streamed-in terrain). */
  notifyCell(cx: number, cy: number): void {
    this.emit(cx, cy, "set");
  }

  private emit(cx: number, cy: number, kind: CellChangeKind, sx?: number, sy?: number): void {
    for (let k = 0; k < this.listeners.length; k++) {
      if (sx === undefined) this.listeners[k](cx, cy, kind);
      else this.listeners[k](cx, cy, kind, sx, sy);
    }
  }
}

function maxHealthAtCore(dist: number): number {
  return maxHealthForDistance(dist) + GROWTH.coreHealthBonus;
}
