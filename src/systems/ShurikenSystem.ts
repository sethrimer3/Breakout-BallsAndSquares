import { FRACTAL_STAR, RAZOR_BLOOM, SHURIKEN } from "../config";
import { gridRaycast, makeRayHit } from "../core/gridRaycast";
import type { PixelWorld } from "../world/PixelWorld";
import type { BulletTargets } from "./CombatSystem";

/** Which Black Market path a star was thrown with. */
export type ShurikenKind = "standard" | "fractal" | "razor";
/** What a stuck star is lodged in. */
export type ShurikenHost = "air" | "terrain" | "target";

export class Shuriken {
  active = false;
  x = 0;
  y = 0;
  /** Normalized flight direction. */
  dx = 0;
  dy = 0;
  speed = 0;
  /** Seconds of flight left before a miss shatters in the air. */
  life = 0;
  points = SHURIKEN.basePoints;
  /** Impact damage. */
  damage = 0;
  /** Damage of each shard it breaks into. */
  shardDamage = 0;
  terrainDamageBonus = 0;
  blightMultiplier = 1;
  halfDamage = false;
  sizeScale = 1;
  ownerId = 0;
  kind: ShurikenKind = "standard";
  /** A Fractal Star's mini star (bursts into plain shards). */
  mini = false;
  /** Fractal Star: shards per mini star, and their damage multiplier. */
  miniShards: number = FRACTAL_STAR.shards;
  fractalMult = 1;
  /** Razor Bloom: damage per grind tick, and seconds to the next tick. */
  grindDamage = 0;
  grindTimer = 0;
  rotation = 0;
  spinDir = 1;
  stuck = false;
  host: ShurikenHost = "air";
  /** Lodged subcell (terrain host). */
  sx = 0;
  sy = 0;
  /** Lodged creature/enemy (target host) and where on it the star sits. */
  target: object | null = null;
  offX = 0;
  offY = 0;
  /** Outward surface normal where it stuck. */
  nx = 0;
  ny = 0;
  fuse = 0;
  maxFuse = 0;
}

export interface ShurikenHooks {
  /** Damage the terrain subcell (sx, sy). Returns the world's damage result. */
  damageTerrain(sh: Shuriken, sx: number, sy: number, x: number, y: number, dx: number, dy: number, damage: number): 0 | 1 | 2;
  /** Impact damage on the target the last `targets.raycast` found. */
  hitTarget(sh: Shuriken, x: number, y: number, damage: number): void;
  /** Grind damage on the creature/enemy a star is lodged in. */
  damageHost(sh: Shuriken, host: object, damage: number): void;
  /** Spawn one shard flying from (x, y) along (dx, dy). */
  spawnShard(sh: Shuriken, x: number, y: number, dx: number, dy: number): void;
  onStick?(sh: Shuriken): void;
  onShatter?(sh: Shuriken): void;
}

/** Where a host creature/enemy is now, or null for things that never move. */
export function hostPosition(o: object): { x: number; y: number } | null {
  const h = o as { kind?: string; hx?: number; hy?: number; seg?: ArrayLike<number>; x?: unknown; y?: unknown };
  if (h.kind === "flower" && typeof h.hx === "number" && typeof h.hy === "number") return { x: h.hx, y: h.hy };
  if (h.kind === "worm" && h.seg) return { x: h.seg[0], y: h.seg[1] };
  if (typeof h.x === "number" && typeof h.y === "number") return { x: h.x, y: h.y };
  return null;
}

/** False once a host creature/enemy/fixture is dead, broken or gone. */
export function hostAlive(o: object): boolean {
  const h = o as { alive?: unknown; hp?: unknown; destroyed?: unknown; broken?: unknown };
  if (h.alive === false) return false;
  if (typeof h.hp === "number" && h.hp <= 0) return false;
  if (h.destroyed === true || h.broken === true) return false;
  return true;
}

const hit = makeRayHit();

/**
 * Shuriken: thrown stars fly straight, stick into the first block or enemy
 * they hit (dealing impact damage) and ride along with anything that moves.
 * After a short fuse they shatter into one shard per point; shards are
 * ordinary short-lived rounds (see CombatSystem.spawnShurikenShard) that deal
 * the secondary damage. A star whose host breaks or dies shatters at once.
 *
 * Fractal Star: the shards are mini stars that stick and burst again.
 * Razor Bloom: a stuck star spins and grinds its host before it shatters.
 */
export class ShurikenSystem {
  readonly items: Shuriken[] = [];
  activeCount = 0;
  /** Telemetry for tests and smoke scripts. */
  totalStuck = 0;
  totalShattered = 0;

  constructor(private world: PixelWorld, private hooks: ShurikenHooks, size = SHURIKEN.poolSize) {
    for (let i = 0; i < size; i++) this.items.push(new Shuriken());
  }

  acquire(): Shuriken | null {
    for (const sh of this.items) {
      if (sh.active) continue;
      Object.assign(sh, new Shuriken());
      sh.active = true;
      this.activeCount++;
      return sh;
    }
    return null;
  }

  release(sh: Shuriken): void {
    if (!sh.active) return;
    sh.active = false;
    sh.target = null;
    this.activeCount--;
  }

  clear(): void {
    for (const sh of this.items) {
      sh.active = false;
      sh.target = null;
    }
    this.activeCount = 0;
  }

  update(dt: number, targets: BulletTargets | null): void {
    for (const sh of this.items) {
      if (!sh.active) continue;
      if (sh.stuck) this.updateStuck(sh, dt);
      else this.updateFlight(sh, dt, targets);
    }
  }

  private updateFlight(sh: Shuriken, dt: number, targets: BulletTargets | null): void {
    const w = this.world;
    sh.rotation += SHURIKEN.spin * sh.spinDir * dt;
    sh.life -= dt;
    if (sh.life <= 0) {
      this.shatter(sh);
      return;
    }
    const dist = sh.speed * dt;
    const terrainHit = gridRaycast(w.subSolidQuery, w.subCellSize, sh.x, sh.y, sh.dx, sh.dy, dist, hit);
    const ct = targets ? targets.raycast(sh.x, sh.y, sh.dx, sh.dy, terrainHit ? hit.t : dist) : -1;
    if (ct >= 0 && targets) {
      const ix = sh.x + sh.dx * ct;
      const iy = sh.y + sh.dy * ct;
      const key = targets.targetKey ?? null;
      this.hooks.hitTarget(sh, ix, iy, sh.damage);
      sh.x = ix;
      sh.y = iy;
      const pos = key ? hostPosition(key) : null;
      if (key) {
        sh.host = "target";
        sh.target = key;
        // Sink a little toward the body so the star reads as lodged in it.
        sh.offX = pos ? ix - pos.x + sh.dx * 1.5 : 0;
        sh.offY = pos ? iy - pos.y + sh.dy * 1.5 : 0;
        if (pos) {
          sh.x = pos.x + sh.offX;
          sh.y = pos.y + sh.offY;
        }
      }
      this.stick(sh, -sh.dx, -sh.dy);
      return;
    }
    if (terrainHit) {
      // Lodge just inside the face it struck.
      sh.x = hit.x - hit.nx * 1.5;
      sh.y = hit.y - hit.ny * 1.5;
      sh.host = "terrain";
      sh.sx = hit.cx;
      sh.sy = hit.cy;
      this.hooks.damageTerrain(sh, hit.cx, hit.cy, hit.x, hit.y, sh.dx, sh.dy, sh.damage);
      this.stick(sh, hit.nx, hit.ny);
      return;
    }
    sh.x += sh.dx * dist;
    sh.y += sh.dy * dist;
    if (!w.inBounds(Math.floor(sh.x / w.cellSize), Math.floor(sh.y / w.cellSize))) this.release(sh);
  }

  private stick(sh: Shuriken, nx: number, ny: number): void {
    sh.stuck = true;
    sh.nx = nx;
    sh.ny = ny;
    sh.fuse = sh.maxFuse;
    sh.grindTimer = RAZOR_BLOOM.tick;
    this.totalStuck++;
    this.hooks.onStick?.(sh);
  }

  private updateStuck(sh: Shuriken, dt: number): void {
    if (sh.host === "terrain" && !this.world.subSolidAt(sh.sx, sh.sy)) {
      this.shatter(sh);
      return;
    }
    if (sh.host === "target" && sh.target) {
      if (!hostAlive(sh.target)) {
        this.shatter(sh);
        return;
      }
      const pos = hostPosition(sh.target);
      if (pos) {
        sh.x = pos.x + sh.offX;
        sh.y = pos.y + sh.offY;
      }
    }
    if (sh.kind === "razor" && !sh.mini && sh.host !== "air") {
      sh.rotation += RAZOR_BLOOM.spin * sh.spinDir * dt;
      sh.grindTimer -= dt;
      while (sh.grindTimer <= 0 && sh.active) {
        sh.grindTimer += RAZOR_BLOOM.tick;
        this.grind(sh);
        // The grind may have broken the host; shatter next frame from where it is.
        if (sh.host === "terrain" && !this.world.subSolidAt(sh.sx, sh.sy)) break;
        if (sh.host === "target" && sh.target && !hostAlive(sh.target)) break;
      }
    }
    sh.fuse -= dt;
    if (sh.fuse <= 0) this.shatter(sh);
  }

  private grind(sh: Shuriken): void {
    if (sh.host === "terrain") {
      this.hooks.damageTerrain(sh, sh.sx, sh.sy, sh.x, sh.y, -sh.nx, -sh.ny, sh.grindDamage);
    } else if (sh.host === "target" && sh.target) {
      this.hooks.damageHost(sh, sh.target, sh.grindDamage);
    }
  }

  /** Break a star into one shard per point (or, on the Fractal path, mini stars). */
  shatter(sh: Shuriken): void {
    if (!sh.active) return;
    const n = sh.mini ? sh.miniShards : sh.points;
    // Shards leave a lodged star from just outside the face it sits in.
    const ox = sh.x + (sh.host === "terrain" ? sh.nx * 2 : 0);
    const oy = sh.y + (sh.host === "terrain" ? sh.ny * 2 : 0);
    this.totalShattered++;
    this.hooks.onShatter?.(sh);
    for (let i = 0; i < n; i++) {
      const a = sh.rotation + (i * Math.PI * 2) / n;
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      if (sh.kind === "fractal" && !sh.mini) this.spawnMini(sh, ox, oy, dx, dy);
      else this.hooks.spawnShard(sh, ox, oy, dx, dy);
    }
    this.release(sh);
  }

  private spawnMini(parent: Shuriken, x: number, y: number, dx: number, dy: number): void {
    const m = this.acquire();
    if (!m) {
      this.hooks.spawnShard(parent, x, y, dx, dy);
      return;
    }
    m.x = x;
    m.y = y;
    m.dx = dx;
    m.dy = dy;
    m.speed = FRACTAL_STAR.speed;
    m.life = FRACTAL_STAR.lifetime;
    m.points = parent.miniShards;
    m.miniShards = parent.miniShards;
    m.mini = true;
    m.kind = "fractal";
    m.damage = parent.shardDamage * FRACTAL_STAR.damageRatio * parent.fractalMult;
    m.shardDamage = parent.shardDamage * 0.5 * parent.fractalMult;
    m.terrainDamageBonus = parent.terrainDamageBonus;
    m.blightMultiplier = parent.blightMultiplier;
    m.halfDamage = parent.halfDamage;
    m.sizeScale = parent.sizeScale;
    m.ownerId = parent.ownerId;
    m.maxFuse = FRACTAL_STAR.fuse;
    m.rotation = Math.atan2(dy, dx);
    m.spinDir = -parent.spinDir;
  }
}
