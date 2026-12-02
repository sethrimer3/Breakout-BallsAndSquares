import { steerHomingBullet } from "./HomingSystem";
import {
  SOLDIER, DRONE, GOO, GALE, REVERSE, VACUUM, BURROWER, RAIL, NAPALM, CRYO, CIRCUIT,
  ASSAULT_RIFLE, BULLET, FLAMETHROWER, GRENADE, KATANA, ROCKET_LAUNCHER, SNIPER_RIFLE, TURRET, SHURIKEN, RAZOR_BLOOM,
} from "../config";
import { ShurikenSystem, type Shuriken } from "./ShurikenSystem";
import { ReverseRevolver, type ReverseShot } from "./ReverseRevolver";
import { OrbitCylinderSystem } from "./OrbitCylinder";
import { DebrisSystem } from "./DebrisSystem";
import { FreezeSystem } from "./FreezeSystem";
import { BurrowerSystem } from "./BurrowerSystem";
import { RailLanceSystem } from "./RailLanceSystem";
import { NapalmSystem } from "./NapalmSystem";
import { OverchargeSystem } from "./OverchargeSystem";
import { CircuitRunnerSystem, chooseOutgoingCardinal } from "./CircuitRunnerSystem";
import { circleIsClear } from "./PhysicsSystem";
import { slashMomentum } from "./Momentum";
import { DEG } from "../core/math";
import { gridRaycast, makeRayHit } from "../core/gridRaycast";
import type { Rng } from "../core/Rng";
import { BulletPool, resetBulletFields, type Bullet } from "../entities/Bullet";
import type { Creature, CreatureSystem } from "../entities/Creatures";
import type { Encounter, LateEncounters } from "./LateEncounters";
import type { Soldier, SoldierStats, Wingman } from "../entities/Soldier";
import { StickyGrenadePool, type StickyGrenade } from "../entities/StickyGrenade";
import { AutoTurretPool, type AutoTurret } from "../entities/AutoTurret";
import { DroneSystem } from "./DroneSystem";
import { LaserSystem } from "./LaserSystem";
import type { DroneShot } from "../entities/Drone";
import { GooOrbSystem } from "./GooOrbSystem";
import { MAT, type PixelWorld } from "../world/PixelWorld";

export interface CombatEvents {
  /** A soldier fired (once per trigger pull). */
  onShot?(s: Soldier, dirX: number, dirY: number, muzzleX: number, muzzleY: number, side?: number): void;
  /** A bullet or explosion damaged/destroyed terrain. result: 1 damaged, 2 destroyed, 0 border. `sub`: hit a 50% pink sub-pixel in cell (cx, cy). */
  onImpact?(
    x: number,
    y: number,
    nx: number,
    ny: number,
    cx: number,
    cy: number,
    result: 0 | 1 | 2,
    sub?: boolean,
    ownerId?: number,
  ): void;
  /** A rocket or cluster bomb detonated at (x, y) with radius (world units). */
  onExplosion?(x: number, y: number, radiusWorld: number, damage?: number, visualOnly?: boolean): void;
  /** A bullet struck a creature. */
  onCreatureHit?(x: number, y: number, nx: number, ny: number): void;
  /** An ordinary round reflected from terrain, after its impact damage. */
  onBulletRicochet?(x: number, y: number, nx: number, ny: number): void;
  onRevolverReturn?(x: number, y: number): void;
  onDroneLaunch?(x: number, y: number): void;
  onDroneShot?(x: number, y: number): void;
  onLaserBounce?(x: number, y: number): void;
  onLaserOverload?(x: number, y: number): void;
  onGooStick?(x: number, y: number, nx: number, ny: number): void;
  onGooRelease?(x: number, y: number): void;
  onGooResidueLost?(x: number, y: number): void;
  onGooLaunchBlocked?(x: number, y: number): void;
  onGooMineBurst?(x: number, y: number, radius: number, damage: number): void;
  /** A sticky grenade was thrown. */
  onGrenadeThrow?(s: Soldier, x: number, y: number, dx: number, dy: number): void;
  /** A sticky grenade stuck to a surface. */
  onGrenadeStick?(x: number, y: number, nx: number, ny: number): void;
  /** A sticky grenade beeped during fuse countdown. */
  onGrenadeBeep?(x: number, y: number, pct: number): void;
  /**
   * A flame jet licked terrain at subcell (sx, sy). Returns true if rubble there
   * is burning, in which case the jet does no damage (see FireSystem).
   */
  /** A shuriken lodged in terrain or an enemy. */
  onShurikenStick?(x: number, y: number, nx: number, ny: number, mini: boolean): void;
  /** A shuriken broke apart into `shards` shards. */
  onShurikenShatter?(x: number, y: number, shards: number, mini: boolean): void;
  onFlameHit?(sx: number, sy: number, x: number, y: number, nx: number, ny: number, sizeScale: number): boolean;
}

const hit = makeRayHit();

/** Something bullets can hit besides terrain. */
export interface BulletTargets {
  /** Distance along the ray to the nearest target within `maxDist`, or -1. */
  raycast(ox: number, oy: number, dx: number, dy: number, maxDist: number, ignored?: ReadonlySet<object>): number;
  readonly targetKey?: object | null;
  /** Damage the target the last `raycast` found. */
  applyHit(damage: number, x: number, y: number): boolean;
}

export class CombatSystem {
  readonly bullets = new BulletPool(BULLET.poolSize);
  readonly grenades = new StickyGrenadePool(GRENADE.poolSize);
  readonly turrets = new AutoTurretPool(TURRET.poolSize);
  readonly telemetry = { bulletRicochets: 0, bulletBounceHistogram: new Array<number>(9).fill(0), katanaDashes: 0, katanaBoostedSeconds: 0, katanaBoostedDamage: 0 };
  readonly goo: GooOrbSystem;
  readonly drones: DroneSystem;
  readonly laser: LaserSystem;
  readonly revolver: ReverseRevolver;
  readonly orbit: OrbitCylinderSystem;
  readonly debris: DebrisSystem;
  readonly freeze: FreezeSystem;
  readonly burrower: BurrowerSystem;
  readonly rail: RailLanceSystem;
  readonly napalm: NapalmSystem;
  readonly overcharge: OverchargeSystem;
  readonly circuit: CircuitRunnerSystem;
  readonly shuriken: ShurikenSystem;
  stats: SoldierStats;
  /** Creatures bullets can hit before the terrain (the Blight's flowers, worms, specimens). */
  targets: BulletTargets | null = null;
  creatures: CreatureSystem | null = null;
  late: LateEncounters | null = null;
  /** Current damaging owner ID for authoritative destruction attribution. */
  private currentOwnerId = 0;
  /** The soldier firing right now, whose own tree shapes the shots they spawn. */
  private shooter: Soldier | null = null;

  constructor(
    private world: PixelWorld,
    private rng: Rng,
    stats: SoldierStats,
    private events: CombatEvents = {},
  ) {
    this.stats = stats;
    this.debris = new DebrisSystem(world);
    this.freeze = new FreezeSystem(world);
    this.orbit = new OrbitCylinderSystem();
    this.burrower = new BurrowerSystem();
    this.rail = new RailLanceSystem(world);
    this.napalm = new NapalmSystem(world);
    this.overcharge = new OverchargeSystem(world);
    this.circuit = new CircuitRunnerSystem();
    this.shuriken = new ShurikenSystem(world, {
      damageTerrain: (sh, sx, sy, x, y, dx, dy, damage) => this.shurikenTerrainHit(sh, sx, sy, x, y, dx, dy, damage),
      hitTarget: (sh, x, y, damage) => {
        this.targets?.applyHit(damage, x, y);
        this.napalm.igniteAt(x, y, 4, sh.ownerId);
        this.events.onCreatureHit?.(x, y, -sh.dx, -sh.dy);
      },
      damageHost: (sh, host, damage) => this.shurikenGrindHost(sh, host, damage),
      spawnShard: (sh, x, y, dx, dy) => this.spawnShurikenShard(sh, x, y, dx, dy),
      onStick: (sh) => this.events.onShurikenStick?.(sh.x, sh.y, sh.nx, sh.ny, sh.mini),
      onShatter: (sh) => this.events.onShurikenShatter?.(sh.x, sh.y, sh.mini ? sh.miniShards : sh.points, sh.mini),
    });

    world.addDestroyListener((cx, cy, isSub, sx, sy) => {
      if (isSub) {
        this.debris.recordSubDestroyed(sx, sy);
        this.freeze.onSubDestroyed(sx, sy, this.currentOwnerId);
        this.overcharge.onSubDestroyed(sx, sy);
      } else {
        this.debris.recordCellDestroyed(cx, cy);
        this.freeze.onCellDestroyed(cx, cy, this.currentOwnerId);
        this.overcharge.onCellDestroyed(cx, cy);
      }
    });

    this.freeze.onShatterHit = (cx, cy, res, isSub, sx, sy, triggerOwnerId) => {
      const cs = this.world.cellSize;
      const ss = this.world.subCellSize;
      const wx = isSub ? (sx + 0.5) * ss : (cx + 0.5) * cs;
      const wy = isSub ? (sy + 0.5) * ss : (cy + 0.5) * cs;
      this.events.onImpact?.(wx, wy, 0, 0, cx, cy, res, isSub, triggerOwnerId);
    };

    this.napalm.onTerrainTick = (cx, cy, res, isSub, sx, sy, ownerId) => {
      const cs = this.world.cellSize;
      const ss = this.world.subCellSize;
      const wx = isSub ? (sx + 0.5) * ss : (cx + 0.5) * cs;
      const wy = isSub ? (sy + 0.5) * ss : (cy + 0.5) * cs;
      this.events.onImpact?.(wx, wy, 0, 0, cx, cy, res, isSub, ownerId);
    };

    this.revolver = new ReverseRevolver((shot,x,y,tx,ty)=>this.replaySegment(shot,x,y,tx,ty), (shot)=>this.events.onRevolverReturn?.(shot.x,shot.y));
    this.drones = new DroneSystem(world, (shot) => this.fireDroneShot(shot), (x,y) => this.events.onDroneLaunch?.(x,y));
    this.laser = new LaserSystem(world, {
      onImpact: (x, y, nx, ny, cx, cy, res, sub, ownerId) => {
        this.napalm.igniteAt(x, y, 4, ownerId ?? 0);
        this.events.onImpact?.(x, y, nx, ny, cx, cy, res, sub, ownerId);
      },
      onBounce: (x,y) => this.events.onLaserBounce?.(x,y),
      onOverload: (x,y) => this.events.onLaserOverload?.(x,y),
      hitCreature: (x,y,dx,dy,distance,damage) => {
        const target = this.targets?.raycast(x,y,dx,dy,distance) ?? -1;
        if (target >= 0) {
          const hx = x + dx * target;
          const hy = y + dy * target;
          this.targets?.applyHit(damage, hx, hy);
          this.napalm.igniteAt(hx, hy, 4, 0);
          this.events.onCreatureHit?.(hx, hy, -dx, -dy);
        }
        return target;
      },
    });
    this.goo = new GooOrbSystem(world, {
      onStick: (orb) => this.events.onGooStick?.(orb.x, orb.y, orb.normalX, orb.normalY),
      onRelease: (orb) => this.events.onGooRelease?.(orb.x, orb.y),
      onResidueLost: (orb) => this.events.onGooResidueLost?.(orb.x, orb.y),
      onMineBurst: (mine) => {
        this.damageBlast(mine, mine.x, mine.y, mine.normalX, mine.normalY, mine.radiusCells, mine.halfDamage);
        this.napalm.igniteAt(mine.x, mine.y, mine.radiusCells * this.world.cellSize, mine.ownerId);
        this.events.onGooMineBurst?.(mine.x, mine.y, mine.radiusCells * this.world.cellSize, mine.damage);
      },
    });
  }

  resetTelemetry(): void {
    this.telemetry.bulletRicochets = this.telemetry.katanaDashes = this.telemetry.katanaBoostedSeconds = this.telemetry.katanaBoostedDamage = 0;
    this.telemetry.bulletBounceHistogram.fill(0);
  }

  clearAll(): void {
    this.bullets.clear();
    this.grenades.clear();
    this.turrets.clear();
    this.goo.clear();
    this.drones.clear();
    this.laser.clear();
    this.revolver.clear();
    this.orbit.clear();
    this.debris.clear();
    this.freeze.clear();
    this.burrower.clear();
    this.rail.clear();
    this.napalm.clear();
    this.overcharge.clear();
    this.circuit.clear();
    this.shuriken.clear();
  }

  /** Soldier body contact removes all remaining HP from a half-size block. */
  crushSubcell(s: Soldier, sx: number, sy: number): void {
    const w = this.world;
    if (!w.subInBounds(sx, sy)) return;
    const cx = sx >> 1, cy = sy >> 1, parent = cy * w.width + cx;
    if (w.health[parent] > 0 || w.boundary[parent]) return;
    const hp = w.subHealth[sy * w.subWidth + sx];
    if (hp === 0) return;
    const prevOwner = this.currentOwnerId;
    this.currentOwnerId = s.id;
    try {
      const result = w.damageSub(sx, sy, hp, true, s.vx, s.vy);
      const speed = Math.hypot(s.vx, s.vy);
      this.events.onImpact?.(
        (sx + 0.5) * w.subCellSize, (sy + 0.5) * w.subCellSize,
        speed > 0 ? -s.vx / speed : 0, speed > 0 ? -s.vy / speed : -1,
        cx, cy, result, true, s.id,
      );
    } finally {
      this.currentOwnerId = prevOwner;
    }
  }

  /** Effective fire rate for a soldier, accounting for active Black Market mutation. */
  effectiveFireRate(s: Soldier): number {
    let rate = this.stats.fireRate;
    switch (s.weapon) {
      case "pistol":
        if (s.mutation === "drone_shepherd") {
          rate = 1 / this.stats.droneReleaseInterval;
        }
        break;
      case "squelch":
        rate = this.stats.gooFireRate;
        break;
      case "shotgun":
        if (s.mutation === "vacuum_pulse") {
          rate = this.stats.shotgunFireRate * 0.5;
        } else {
          rate = this.stats.shotgunFireRate;
        }
        break;
      case "assault_rifle":
        rate = this.stats.arFireRate;
        break;
      case "rocket_launcher":
        rate = this.stats.rocketFireRate;
        break;
      case "sniper_rifle":
        if (s.mutation === "chromatic_prism") {
          rate = this.stats.prismFireRate;
        } else {
          rate = this.stats.sniperFireRate;
        }
        break;
      case "katana":
        rate = this.stats.katanaFireRate;
        break;
      case "flamethrower":
        rate = this.stats.flameFireRate;
        break;
      case "shuriken":
        rate = this.stats.shurikenFireRate;
        break;
    }
    return rate * this.stats.globalFireRateMult * s.mods.fireRateMult * s.fireRateScale;
  }

  private readonly wingmanHit = makeRayHit();

  /** Follow the flanks with a short lag, pulling inward when there is cover between them. */
  updateWingmen(s: Soldier, dt: number): void {
    if (s.wingmen.length === 0) return;
    const dx = Math.cos(s.facingAngle);
    const dy = Math.sin(s.facingAngle);
    const blend = s.wingmenPositioned ? 1 - Math.exp(-s.wingmanTracking * dt) : 1;
    const rear = SOLDIER.renderRadius * 1.4;
    const flank = SOLDIER.renderRadius * 2.35 * s.wingmanSpacing;
    const maxDistance = Math.hypot(rear, flank) * 1.2;
    for (const wing of s.wingmen) {
      const targetX = s.x - dx * rear - dy * flank * wing.side;
      const targetY = s.y - dy * rear + dx * flank * wing.side;
      const ox = wing.x + (targetX - wing.x) * blend - s.x;
      const oy = wing.y + (targetY - wing.y) * blend - s.y;
      const distance = Math.hypot(ox, oy);
      const nx = distance > 0 ? ox / distance : dx;
      const ny = distance > 0 ? oy / distance : dy;
      let reach = Math.min(maxDistance, distance);
      if (gridRaycast(this.world.subSolidQuery, this.world.subCellSize, s.x, s.y, nx, ny, reach, this.wingmanHit)) {
        reach = Math.max(0, this.wingmanHit.t - 1.8);
      }
      while (reach > 0 && !circleIsClear(this.world, s.x + nx * reach, s.y + ny * reach, 1.8)) {
        reach = Math.max(0, reach - 1.8);
      }
      wing.x = s.x + nx * reach;
      wing.y = s.y + ny * reach;
    }
    s.wingmenPositioned = true;
  }

  /** Tick a soldier's weapon according to its equipped weapon type. */
  updateSoldier(s: Soldier, dt: number): void {
    if (s.isManual) {
      this.updateWingmen(s, dt);
      return; // Driven by player control in Game.step
    }

    if (s.behavior === "sentry_slow") {
      s.facingAngle += (Math.PI / 3) * dt;
    } else if (s.behavior === "sentry_fast") {
      s.facingAngle += (4 * Math.PI / 3) * dt;
    }

    if (s.wingmen.length && Math.hypot(s.vx, s.vy) > 1e-6) s.facingAngle = Math.atan2(s.vy, s.vx);
    this.updateWingmen(s, dt);
    const rate = this.effectiveFireRate(s);
    const interval = 1 / Math.max(0.05, rate);

    // Rail Lance uses an explicit charge cycle with an aim-lock phase before firing once.
    if (s.weapon === "sniper_rifle" && s.mutation === "rail_lance") {
      this.advanceRailCharge(s, dt);
      return;
    }

    // Vacuum Pulse reserves in-range debris during the intake window before firing.
    if (s.weapon === "shotgun" && s.mutation === "vacuum_pulse") {
      if (s.fireCooldown <= VACUUM.intakeDuration) {
        this.debris.reserveInRange(s.id, s.x, s.y, this.stats.vacuumRange);
      }
    }

    s.fireCooldown -= dt;
    let guard = 0;
    while (s.fireCooldown <= 0 && guard++ < 8) {
      this.fire(s);
      if (s.mods.twinChance > 0 && this.rng.next() < s.mods.twinChance) this.fire(s);
      s.fireCooldown += interval;
    }
  }

  /** Fire along the soldier's current velocity, aim direction, or explicit vector. */
  fire(s: Soldier, overrideDx?: number, overrideDy?: number): void {
    let dx = 0;
    let dy = 0;
    if (overrideDx !== undefined && overrideDy !== undefined) {
      const len = Math.hypot(overrideDx, overrideDy);
      if (len > 1e-6) {
        dx = overrideDx / len;
        dy = overrideDy / len;
      }
    }
    if (dx === 0 && dy === 0) {
      const vlen = Math.hypot(s.vx, s.vy);
      if (vlen > 1e-6) {
        dx = s.vx / vlen;
        dy = s.vy / vlen;
      } else if (Number.isFinite(s.facingAngle)) {
        dx = Math.cos(s.facingAngle);
        dy = Math.sin(s.facingAngle);
      }
    }
    if (dx === 0 && dy === 0) return;
    s.facingAngle = Math.atan2(dy, dx);
    if (s.wingmen.length) {
      this.updateWingmen(s, 0);
      for (const wing of s.wingmen) this.fireFrom(s, dx, dy, wing.x, wing.y, s.radius * 0.5, wing);
    } else {
      this.fireFrom(s, dx, dy, s.x, s.y, s.radius);
    }
  }

  private fireFrom(s: Soldier, dx: number, dy: number, x: number, y: number, radius: number, wing?: Wingman): void {
    this.shooter = s;

    if (s.weapon === "pistol" && s.mutation === "drone_shepherd") {
      this.drones.release(s, this.stats, x, y);
      this.shooter = null;
      return;
    } else if (s.weapon === "sniper_rifle" && s.mutation === "chromatic_prism") {
      this.laser.traceShot(s, dx, dy, this.stats, x, y);
    } else if (s.weapon === "sniper_rifle" && s.mutation === "rail_lance") {
      if (!s.railCharging) {
        s.railCharging = true;
        s.railCharge = 0;
        s.railChargeTotal = 1 / Math.max(0.05, this.effectiveFireRate(s));
        s.railLockDx = dx;
        s.railLockDy = dy;
      }
      this.shooter = null;
      return;
    } else if (s.weapon === "squelch") {
      const orb = this.goo.launch({
        // Cast from the center so a muzzle beside a thin wall cannot skip it.
        x: x, y: y, dx, dy, ownerId: s.id,
        mass: this.stats.gooMass, distance: this.stats.gooDistance,
        speed: GOO.speed * this.stats.globalBulletSpeedMult * s.mods.bulletSpeedMult,
        damage: (this.stats.gooDamage + this.stats.globalDamageBonus + s.mods.damageBonus) * s.damageScale,
        sizeScale: s.projectileScale,
        halfDamage: s.damageScale < 1,
        dwell: this.stats.gooDwell, radius: this.stats.gooRadius * s.projectileScale, residue: this.stats.gooResidue,
        terrainDamageBonus: s.mods.terrainDamageBonus * s.damageScale,
        blightMultiplier: s.mods.blightMult,
      });
      if (!orb) {
        this.shooter = null;
        this.events.onGooLaunchBlocked?.(x, y);
        return;
      }
    } else if (s.weapon === "shotgun" && s.mutation === "vacuum_pulse") {
      this.debris.reserveInRange(s.id, x, y, this.stats.vacuumRange);
      const consumed = this.debris.consumeFor(s.id);
      const minBasePellets = Math.max(2, Math.floor(this.stats.shotgunPellets * 0.5));
      const rawPellets = (consumed.mass > 0 ? this.stats.shotgunPellets : minBasePellets) + Math.floor(consumed.mass * VACUUM.pelletsPerMass);
      const n = Math.min(VACUUM.maxPellets, Math.max(2, rawPellets));
      const overflowPellets = Math.max(0, rawPellets - VACUUM.maxPellets);
      const dmg = this.stats.shotgunDamage + consumed.mass * this.stats.vacuumDamagePerMass + overflowPellets * VACUUM.overflowDamagePerPellet;
      const halfSpreadRad = this.stats.shotgunSpreadDeg * DEG;
      for (let i = 0; i < n; i++) {
        const t = n === 1 ? 0 : (i / (n - 1)) * 2 - 1;
        const jitter = this.rng.range(-0.18, 0.18) * halfSpreadRad;
        const a = t * halfSpreadRad + jitter;
        const c = Math.cos(a);
        const sn = Math.sin(a);
        const spd = this.stats.shotgunBulletSpeed * this.rng.range(0.92, 1.08);
        const b = this.spawnBullet(
          x, y, dx * c - dy * sn, dx * sn + dy * c,
          spd, dmg, this.stats.shotgunLifetime, radius + BULLET.muzzleGap,
          s.id, 0, 0, 0, 0,
        );
        if (b) {
          b.vacuumPellet = true;
          b.bounceLeft = 0; // Vacuum Pulse does not inherit Shotgun Rebound.
        }
      }
    } else if (s.weapon === "shotgun") {
      const n = Math.max(1, this.stats.shotgunPellets);
      const halfSpreadRad = this.stats.shotgunSpreadDeg * DEG;
      for (let i = 0; i < n; i++) {
        const t = n === 1 ? 0 : (i / (n - 1)) * 2 - 1;
        const jitter = this.rng.range(-0.18, 0.18) * halfSpreadRad;
        const a = t * halfSpreadRad + jitter;
        const c = Math.cos(a);
        const sn = Math.sin(a);
        const spd = this.stats.shotgunBulletSpeed * this.rng.range(0.92, 1.08);
        this.spawnBullet(
          x,
          y,
          dx * c - dy * sn,
          dx * sn + dy * c,
          spd,
          this.stats.shotgunDamage,
          this.stats.shotgunLifetime,
          radius + BULLET.muzzleGap,
          s.id,
          0,
          0,
          0,
          0,
        );
      }
    } else if (s.weapon === "assault_rifle") {
      const isOvercharge = s.mutation === "overcharge_conductor";
      const isCircuit = s.mutation === "circuit_runner";
      const halfSpreadRad = (isOvercharge ? this.stats.overchargeSpreadDeg : this.stats.arSpreadDeg) * DEG;
      const a = this.rng.range(-halfSpreadRad, halfSpreadRad);
      const c = Math.cos(a);
      const sn = Math.sin(a);
      const b = this.spawnBullet(
        x,
        y,
        dx * c - dy * sn,
        dx * sn + dy * c,
        isCircuit ? Math.max(CIRCUIT.headSpeed, this.stats.arBulletSpeed) : this.stats.arBulletSpeed,
        isOvercharge ? 0 : this.stats.arDamage,
        isCircuit ? Math.max(ASSAULT_RIFLE.lifetime, this.stats.circuitRange / Math.max(1, CIRCUIT.headSpeed) + 0.5) : ASSAULT_RIFLE.lifetime,
        radius + BULLET.muzzleGap,
        s.id,
        isCircuit ? this.stats.circuitPierce + this.stats.arPierce : this.stats.arPierce,
        0,
        0,
        0,
      );
      if (b && isOvercharge) {
        b.overcharge = true;
        b.damage = 0;
        b.terrainDamageBonus = 0;
        b.overchargePower = Math.max(1, (this.stats.arDamage + this.stats.globalDamageBonus + (s.mods?.damageBonus ?? 0)) * this.stats.overchargePowerMult);
        b.overchargeTerrainBonus = s.mods.terrainDamageBonus * s.damageScale;
      } else if (b && isCircuit) {
        b.circuit = true;
        b.circuitMaxRange = this.stats.circuitRange;
        b.circuitTraveled = 0;
        b.distanceLeft = this.stats.circuitRange;
        b.circuitPrevX = b.x;
        b.circuitPrevY = b.y;
      }
    } else if (s.weapon === "rocket_launcher") {
      const isBurrower = s.mutation === "burrower";
      const isFreeze = s.mutation === "freeze_rockets";
      const b = this.spawnBullet(
        x,
        y,
        dx,
        dy,
        this.stats.rocketBulletSpeed,
        isFreeze ? 0 : this.stats.rocketDamage,
        ROCKET_LAUNCHER.lifetime,
        radius + BULLET.muzzleGap,
        s.id,
        0,
        this.stats.rocketBlastRadius,
        isBurrower || isFreeze ? 0 : this.stats.rocketClusterCount,
        1,
      );
      if (b) {
        if (isBurrower) {
          b.burrowerGroupId = this.burrower.allocateGroupId();
          b.clusterCount = Math.min(BURROWER.maxMineCount + this.stats.burrowerExtraMines, BURROWER.mineCount + this.stats.burrowerExtraMines + this.stats.rocketClusterCount);
        } else if (isFreeze) {
          b.freezeRocket = true;
          b.damage = 0;
        }
      }
    } else if (s.weapon === "sniper_rifle") {
      const isCrit = this.stats.sniperCritChance > 0 && this.rng.next() < this.stats.sniperCritChance;
      const dmg = isCrit ? this.stats.sniperDamage * 2 : this.stats.sniperDamage;
      this.spawnBullet(
        x,
        y,
        dx,
        dy,
        this.stats.sniperBulletSpeed,
        dmg,
        SNIPER_RIFLE.lifetime,
        radius + BULLET.muzzleGap,
        s.id,
        this.stats.sniperPierce,
        0,
        0,
        2,
      );
    } else if (s.weapon === "katana") {
      const gale=s.mutation === "gale_edge";
      if(gale && this.bullets.items.filter(b=>b.active&&b.gale).length>=GALE.poolCap){this.shooter=null;return;}
      s.slashIndex = ((s.slashIndex ?? 0) + 1) % 2;
      const tilt = (s.slashIndex === 0 ? -1 : 1) * 0.38;

      this.spawnSlash(
        x,
        y,
        dx,
        dy,
        this.stats.katanaBulletSpeed,
        this.stats.katanaDamage,
        gale ? this.stats.galeDistance / (this.stats.katanaBulletSpeed * this.stats.globalBulletSpeedMult * s.mods.bulletSpeedMult) + 0.1 : KATANA.lifetime,
        radius + BULLET.muzzleGap,
        s.id,
        gale ? this.stats.galePierce + this.stats.katanaPierce - KATANA.pierce : this.stats.katanaPierce,
        this.stats.katanaBlightMultiplier,
        gale ? Math.max(GALE.width,this.stats.katanaSlashWidth) + this.stats.galeWidth - GALE.width : this.stats.katanaSlashWidth,
        tilt,
        wing,
      );

      // Multishot: fire a cross-slash in the opposite direction!
      if (this.stats.multishotChance > 0 && this.rng.next() < this.stats.multishotChance) {
        this.spawnSlash(
          x,
          y,
          dx,
          dy,
          this.stats.katanaBulletSpeed,
          this.stats.katanaDamage,
          gale ? this.stats.galeDistance / (this.stats.katanaBulletSpeed * this.stats.globalBulletSpeedMult * s.mods.bulletSpeedMult) + 0.1 : KATANA.lifetime,
          radius + BULLET.muzzleGap,
          s.id,
          gale ? this.stats.galePierce + this.stats.katanaPierce - KATANA.pierce : this.stats.katanaPierce,
          this.stats.katanaBlightMultiplier,
          gale ? Math.max(GALE.width,this.stats.katanaSlashWidth) + this.stats.galeWidth - GALE.width : this.stats.katanaSlashWidth,
          -tilt,
          wing,
        );
      }
    } else if (s.weapon === "flamethrower") {
      const isNapalm = s.mutation === "napalm_garden";
      const isCryo = s.mutation === "cryospray";
      const spread = isCryo ? CRYO.spreadDeg : isNapalm ? NAPALM.spreadDeg : FLAMETHROWER.spreadDeg;
      const halfSpreadRad = spread * DEG;
      const a = this.rng.range(-halfSpreadRad, halfSpreadRad);
      const c = Math.cos(a);
      const sn = Math.sin(a);
      const spd = (isCryo ? CRYO.speed : isNapalm ? NAPALM.spraySpeed : FLAMETHROWER.bulletSpeed) * this.rng.range(0.85, 1.15);
      const life = (isCryo ? CRYO.lifetime * this.stats.cryoReachMult : isNapalm ? NAPALM.sprayLifetime : this.stats.flameLifetime) * this.rng.range(0.85, 1.1);
      const b = this.spawnBullet(
        x,
        y,
        dx * c - dy * sn,
        dx * sn + dy * c,
        spd,
        isCryo ? 0 : this.stats.flameDamage,
        life,
        radius + BULLET.muzzleGap,
        s.id,
        0,
        0,
        0,
        4,
      );
      if (b) {
        if (isNapalm) {
          b.napalmSpray = true;
        } else if (isCryo) {
          b.cryoSpray = true;
          b.damage = 0;
        }
      }
    } else if (s.weapon === "shuriken") {
      this.throwShuriken(s, x, y, dx, dy);
    } else if (s.weapon === "pistol" && s.mutation === "orbit_cylinder") {
      const dmg = Math.round((this.stats.damage + this.stats.globalDamageBonus + s.mods.damageBonus) * this.stats.orbitDamageMult) * s.damageScale;
      const spd = this.stats.bulletSpeed * this.stats.globalBulletSpeedMult * s.mods.bulletSpeedMult;
      const bounces = s.mods.pierce > 0 ? 0 : this.stats.pistolBounces;
      this.orbit.maxRounds = this.stats.orbitMaxRounds;
      this.orbit.loadRound(s, dmg, spd, bounces, s.mods.terrainDamageBonus * s.damageScale, s.mods.blightMult, s.mods.pierce, wing);
      if (this.stats.multishotChance > 0 && this.rng.next() < this.stats.multishotChance) {
        this.orbit.loadRound(s, dmg, spd, bounces, s.mods.terrainDamageBonus * s.damageScale, s.mods.blightMult, s.mods.pierce, wing);
      }
    } else {
      // Pistol
      this.spawnBullet(
        x,
        y,
        dx,
        dy,
        this.stats.bulletSpeed,
        this.stats.damage,
        BULLET.lifetime,
        radius + BULLET.muzzleGap,
        s.id,
        0,
        0,
        0,
        0,
      );
      if (this.stats.multishotChance > 0 && this.rng.next() < this.stats.multishotChance) {
        const pairs = Math.max(1, Math.floor(BULLET.multishotExtra / 2));
        for (let p = 1; p <= pairs; p++) {
          const a = BULLET.multishotSpreadDeg * DEG * p;
          for (const sign of [-1, 1]) {
            const c = Math.cos(a * sign);
            const sn = Math.sin(a * sign);
            this.spawnBullet(
              x,
              y,
              dx * c - dy * sn,
              dx * sn + dy * c,
              this.stats.bulletSpeed,
              this.stats.damage,
              BULLET.lifetime,
              radius + BULLET.muzzleGap,
              s.id,
              0,
              0,
              0,
              0,
            );
          }
        }
      }
    }
    this.shooter = null;
    const off = radius + BULLET.muzzleGap;
    this.events.onShot?.(s, dx, dy, x + dx * off, y + dy * off, wing?.side);
  }

  private spawnBullet(
    x: number,
    y: number,
    dx: number,
    dy: number,
    speed: number,
    damage: number,
    life: number,
    pendingAdvance: number,
    ownerId: number,
    pierceLeft: number,
    explosionRadius: number,
    clusterCount: number,
    style: 0 | 1 | 2 | 3 | 4,
    sizeScale = this.shooter?.projectileScale ?? 1,
    damageScale = this.shooter?.damageScale ?? 1,
  ): Bullet | null {
    const b = this.bullets.acquire();
    if (!b) return null;
    resetBulletFields(b);
    b.x = x;
    b.y = y;
    b.dx = dx;
    b.dy = dy;
    const mods = this.shooter?.mods;
    b.speed = speed * this.stats.globalBulletSpeedMult * (mods?.bulletSpeedMult ?? 1);
    b.halfDamage = damageScale < 1;
    b.sizeScale = sizeScale;
    b.terrainDamageBonus = (mods?.terrainDamageBonus ?? 0) * damageScale;
    b.damage = (damage + this.stats.globalDamageBonus + (mods?.damageBonus ?? 0)) * damageScale;
    b.life = life;
    b.maxLife = life;
    b.traveled = 0;
    b.totalTraveled = 0;
    b.pendingAdvance = pendingAdvance;
    b.ownerId = ownerId;
    b.pierceLeft = pierceLeft + (explosionRadius > 0 ? 0 : (mods?.pierce ?? 0));
    // Snapshot eligibility at launch: spending a piercing budget must never
    // turn the same round into ricochet ammunition later in its flight.
    const weapon = this.shooter?.weapon;
    b.homing = weapon === "shotgun" && this.shooter?.mutation === "homing_shotgun";
    b.bounceLeft = style === 0 && explosionRadius === 0 && b.pierceLeft === 0
      ? weapon === "pistol" ? this.stats.pistolBounces : weapon === "shotgun" ? this.stats.shotgunBounces : 0
      : 0;
    b.bounceRetention = weapon === "shotgun" ? 0.7 : 1;
    b.explosionRadius = explosionRadius * sizeScale;
    b.clusterCount = clusterCount;
    b.style = style;
    b.blightMultiplier = mods?.blightMult ?? 1;
    b.slashWidth = 0;
    b.slashAngle = 0;
    b.afterimage = false;
    b.fromDrone = false;
    b.bounces = 0;
    b.momentumBoosted = false;
    b.gale = false; b.galeCells.clear(); b.distanceLeft = Infinity; b.replay = null;
    b.burrowerGroupId = 0;
    b.burrowerDrilling = false;
    b.burrowerDrillDist = 0;
    b.burrowerDrilledCells = 0;
    b.burrowerMinesPlaced = 0;
    b.burrowerLastMineDist = -999;
    b.freezeRocket = false;
    b.vacuumPellet = false;
    b.napalmSpray = false;
    b.cryoSpray = false;
    if (weapon === "pistol" && this.shooter?.mutation === "reverse_revolver") {
      b.replay=this.revolver.begin(x,y,b.speed,Math.round(b.damage * this.stats.reverseDamageMult / damageScale) * damageScale,b.terrainDamageBonus,b.blightMultiplier,ownerId,this.stats.reversePause);
      if(!b.replay){this.bullets.release(b);return null;}
      b.replay.coreDamageBonus = this.stats.coreDamageBonus * damageScale;
      b.replay.sizeScale = sizeScale;
      b.replay.halfDamage = b.halfDamage;
    }
    if (style === 0) this.telemetry.bulletBounceHistogram[0]++;
    return b;
  }

  private spawnSlash(
    x: number,
    y: number,
    dx: number,
    dy: number,
    speed: number,
    damage: number,
    life: number,
    pendingAdvance: number,
    ownerId: number,
    pierceLeft: number,
    blightMultiplier: number,
    slashWidth: number,
    slashAngle: number,
    wing?: Wingman,
  ): void {
    if(this.shooter?.mutation === "gale_edge" && this.bullets.items.filter(b=>b.active&&b.gale).length>=GALE.poolCap)return;
    const b = this.bullets.acquire();
    if (!b) return;
    resetBulletFields(b);
    b.x = x;
    b.y = y;
    b.dx = dx;
    b.dy = dy;
    const mods = this.shooter?.mods;
    b.speed = speed * this.stats.globalBulletSpeedMult * (mods?.bulletSpeedMult ?? 1);
    const damageScale = this.shooter?.damageScale ?? 1;
    b.halfDamage = damageScale < 1;
    b.sizeScale = this.shooter?.projectileScale ?? 1;
    b.terrainDamageBonus = (mods?.terrainDamageBonus ?? 0) * damageScale;
    b.damage = (damage + this.stats.globalDamageBonus + (mods?.damageBonus ?? 0)) * damageScale;
    b.life = life;
    b.maxLife = life;
    b.traveled = 0;
    b.totalTraveled = 0;
    b.bounceLeft = 0;
    b.bounceRetention = 1;
    b.pendingAdvance = pendingAdvance;
    b.ownerId = ownerId;
    b.pierceLeft = pierceLeft + (mods?.pierce ?? 0);
    b.explosionRadius = 0;
    b.clusterCount = 0;
    b.style = 3;
    b.blightMultiplier = blightMultiplier * (mods?.blightMult ?? 1);
    const boost = this.shooter ? slashMomentum(this.shooter, this.stats) : { damage: 1, width: 1 };
    b.damage = Math.max(damageScale, Math.round(b.damage * boost.damage / damageScale) * damageScale);
    b.slashWidth = slashWidth * boost.width * b.sizeScale;
    b.fromDrone = false;
    b.bounces = 0;
    b.momentumBoosted = boost.damage > 1;
    b.afterimage = this.shooter?.dashAfterimage ?? false;
    if (this.shooter) this.shooter.dashAfterimage = false;
    b.slashAngle = slashAngle;
    b.replay=null; b.gale=this.shooter?.mutation === "gale_edge";
    b.galeCells.clear();
    b.distanceLeft = b.gale ? this.stats.galeDistance : Infinity;
    b.ownerWingman = wing ?? null;
    b.ownerSoldier = this.shooter;
    b.slashCircular = false;
    b.slashHitDone = false;
    b.slashRange = b.gale ? 0 : this.stats.katanaSlashRange * b.sizeScale;
    if (!b.gale) {
      // Stationary melee slash: does not move forward; sits right in front of the player.
      b.speed = 0;
      b.pendingAdvance = 0;
      b.slashOffset = pendingAdvance + b.slashRange * 0.45;
      b.x = x + dx * b.slashOffset;
      b.y = y + dy * b.slashOffset;
    }
  }

  /** Spawn a 360-degree circular katana swipe centered on the soldier (triggered on wall bounce). */
  private spawnCircularSwipe(s: Soldier, nx: number, ny: number): void {
    const b = this.bullets.acquire();
    if (!b) return;
    resetBulletFields(b);
    const len = Math.hypot(nx, ny) || 1;
    b.dx = nx / len;
    b.dy = ny / len;
    b.x = s.x;
    b.y = s.y;
    const mods = s.mods;
    b.speed = 0;
    b.terrainDamageBonus = (mods?.terrainDamageBonus ?? 0) * s.damageScale;
    const baseDmg = this.stats.katanaDamage + this.stats.globalDamageBonus + (mods?.damageBonus ?? 0);
    const boost = slashMomentum(s, this.stats);
    b.damage = Math.max(1, Math.round(baseDmg * boost.damage)) * s.damageScale;
    b.life = KATANA.lifetime;
    b.maxLife = KATANA.lifetime;
    b.ownerId = s.id;
    b.ownerSoldier = s;
    b.pierceLeft = this.stats.katanaPierce + (mods?.pierce ?? 0);
    b.style = 3;
    b.halfDamage = s.damageScale < 1;
    b.blightMultiplier = this.stats.katanaBlightMultiplier * (mods?.blightMult ?? 1);
    b.slashWidth = this.stats.katanaSlashWidth * boost.width * s.projectileScale;
    b.slashRange = this.stats.katanaSlashRange * s.projectileScale;
    b.slashOffset = 0;
    b.slashAngle = 0;
    b.slashCircular = true;
    b.slashHitDone = false;
    b.momentumBoosted = boost.damage > 1;
    b.afterimage = s.dashAfterimage;
    s.dashAfterimage = false;
  }

  /**
   * Shared Rail Lance charge state machine used by both autonomous and manual control.
   * Returns true if a strike fired on this step.
   */
  advanceRailCharge(s: Soldier, dt: number, manualDx?: number, manualDy?: number): boolean {
    if (!s.alive || s.weapon !== "sniper_rifle" || s.mutation !== "rail_lance") return false;
    const rate = this.effectiveFireRate(s);
    const interval = 1 / Math.max(0.05, rate);
    if (!s.railCharging) {
      s.railCharging = true;
      s.railCharge = 0;
      s.railChargeTotal = interval;
    }
    s.railChargeTotal = interval;
    s.railCharge += dt;
    const lockStart = s.railChargeTotal * (1 - RAIL.aimLockFraction);
    if (s.railCharge < lockStart) {
      if (manualDx !== undefined && manualDy !== undefined) {
        const len = Math.hypot(manualDx, manualDy);
        if (len > 1e-6) {
          s.railLockDx = manualDx / len;
          s.railLockDy = manualDy / len;
          s.facingAngle = Math.atan2(s.railLockDy, s.railLockDx);
        }
      } else {
        const vlen = Math.hypot(s.vx, s.vy);
        if (vlen > 1e-6) {
          s.railLockDx = s.vx / vlen;
          s.railLockDy = s.vy / vlen;
          s.facingAngle = Math.atan2(s.railLockDy, s.railLockDx);
        } else {
          s.railLockDx = Math.cos(s.facingAngle);
          s.railLockDy = Math.sin(s.facingAngle);
        }
      }
    }
    if (s.railCharge >= s.railChargeTotal) {
      s.railCharge -= s.railChargeTotal;
      this.fireRailLance(s, s.railLockDx, s.railLockDy);
      if (s.mods.twinChance > 0 && this.rng.next() < s.mods.twinChance) {
        this.fireRailLance(s, s.railLockDx, s.railLockDy);
      }
      return true;
    }
    return false;
  }

  cancelRailCharge(s: Soldier): void {
    s.railCharging = false;
    s.railCharge = 0;
  }

  private fireRailLance(s: Soldier, dx: number, dy: number): void {
    if (s.wingmen.length) {
      this.updateWingmen(s, 0);
      for (const wing of s.wingmen) {
        this.fireRailFrom(s, dx, dy, wing.x, wing.y);
        this.events.onShot?.(s, dx, dy, wing.x, wing.y, wing.side);
      }
    } else {
      this.fireRailFrom(s, dx, dy, s.x, s.y);
    }
  }

  private fireRailFrom(s: Soldier, dx: number, dy: number, x: number, y: number): void {
    const isCrit = this.stats.sniperCritChance > 0 && this.rng.next() < this.stats.sniperCritChance;
    const baseDmg = Math.round((this.stats.sniperDamage + this.stats.globalDamageBonus + s.mods.damageBonus) * this.stats.railDamageMult);
    const dmg = baseDmg * (isCrit ? 2 : 1) * s.damageScale;
    const pierce = this.stats.sniperPierce + this.stats.railPierce + s.mods.pierce;
    const prevOwner = this.currentOwnerId;
    this.currentOwnerId = s.id;
    try {
      this.rail.fireStrike(
        s,
        x,
        y,
        dx,
        dy,
        dmg,
        pierce,
        isCrit,
        this.targets,
        (cx, cy, res, sub, hx, hy, nx, ny, ownerId) => {
          if (res > 0) this.napalm.igniteAt(hx, hy, 4, ownerId);
          this.events.onImpact?.(hx, hy, nx, ny, cx, cy, res, sub, ownerId);
        },
        (hx, hy, nx, ny) => {
          this.napalm.igniteAt(hx, hy, 4, s.id);
          this.events.onCreatureHit?.(hx, hy, nx, ny);
        },
      );
    } finally {
      this.currentOwnerId = prevOwner;
    }
  }

  /** Base damage of one equipped-weapon hit, before crits, terrain rolls or pellet count. */
  private reboundWeaponDamage(s: Soldier): number {
    const stats = this.stats;
    switch (s.weapon) {
      case "shotgun": return stats.shotgunDamage;
      case "squelch": return stats.gooDamage;
      case "assault_rifle": return stats.arDamage;
      case "rocket_launcher": return stats.rocketDamage;
      case "sniper_rifle": return s.mutation === "chromatic_prism" ? stats.prismDamage :
        s.mutation === "rail_lance" ? stats.sniperDamage * stats.railDamageMult : stats.sniperDamage;
      case "katana": return stats.katanaDamage;
      case "flamethrower": return stats.flameDamage;
      case "shuriken": return stats.shurikenDamage;
      case "pistol": return s.mutation === "drone_shepherd" ? stats.droneDamage : stats.damage;
    }
  }

  private explodeOnBounce(s: Soldier, nx: number, ny: number): void {
    const damage = (this.reboundWeaponDamage(s) + this.stats.globalDamageBonus + s.mods.damageBonus) * s.reboundDamageScale;
    const x = s.x - nx * s.radius;
    const y = s.y - ny * s.radius;
    const radius = s.reboundRadiusCells * this.world.cellSize;
    const prevOwner = this.currentOwnerId;
    this.currentOwnerId = s.id;
    try {
      this.damageBlast({ damage, ownerId: s.id, terrainDamageBonus: 0, blightMultiplier: 1 },
        x, y, nx, ny, s.reboundRadiusCells, false, true);
    } finally {
      this.currentOwnerId = prevOwner;
    }
    this.napalm.igniteAt(x, y, radius, s.id);
    this.events.onExplosion?.(x, y, radius, damage);
  }

  /** Called by PhysicsSystem on a real reflected-wall collision (not sliding/rescue/sentry). */
  onSoldierBounce(s: Soldier, nx: number, ny: number): void {
    if (s.reboundDamageScale > 0) this.explodeOnBounce(s, nx, ny);
    if (s.weapon === "katana" && this.stats.katanaWallSwipe) {
      this.spawnCircularSwipe(s, nx, ny);
      this.events.onShot?.(s, nx, ny, s.x, s.y);
    }
    if (s.weapon === "pistol" && s.mutation === "orbit_cylinder") {
      this.orbit.releaseOnBounce(s, nx, ny, (x, y, dx, dy, speed, damage, life, ownerId, bounces, terrainDamageBonus, blightMultiplier, pierce) => {
        const b = this.bullets.acquire();
        if (!b) return false;
        resetBulletFields(b);
        b.x = x; b.y = y; b.dx = dx; b.dy = dy;
        b.sizeScale = s.projectileScale;
        b.halfDamage = s.damageScale < 1;
        b.speed = speed; b.damage = damage; b.life = life; b.maxLife = life;
        b.traveled = 0; b.totalTraveled = 0; b.pendingAdvance = 0;
        b.ownerId = ownerId; b.pierceLeft = pierce;
        b.bounceLeft = pierce === 0 ? bounces : 0;
        b.bounceRetention = 1; b.explosionRadius = 0; b.clusterCount = 0; b.style = 0;
        b.terrainDamageBonus = terrainDamageBonus; b.blightMultiplier = blightMultiplier;
        b.slashWidth = 0; b.slashAngle = 0; b.afterimage = false; b.fromDrone = false;
        b.bounces = 0; b.momentumBoosted = false;
        b.gale = false; b.galeCells.clear(); b.distanceLeft = Infinity; b.replay = null;
        b.burrowerGroupId = 0; b.burrowerDrilling = false; b.burrowerDrillDist = 0;
        b.burrowerDrilledCells = 0; b.burrowerMinesPlaced = 0; b.burrowerLastMineDist = -999;
        b.freezeRocket = false; b.vacuumPellet = false; b.napalmSpray = false; b.cryoSpray = false;
        this.telemetry.bulletBounceHistogram[0]++;
        return true;
      });
    }
  }

  /** Release Orbit Cylinder rounds manually (e.g. when manual commander stops firing). */
  releaseOrbitManual(s: Soldier): number {
    if (s.weapon !== "pistol" || s.mutation !== "orbit_cylinder") return 0;
    return this.orbit.releaseManual(s, (x, y, dx, dy, speed, damage, life, ownerId, bounces, terrainDamageBonus, blightMultiplier, pierce) => {
      const b = this.bullets.acquire();
      if (!b) return false;
      resetBulletFields(b);
      b.x = x; b.y = y; b.dx = dx; b.dy = dy;
      b.sizeScale = s.projectileScale;
      b.halfDamage = s.damageScale < 1;
      b.speed = speed; b.damage = damage; b.life = life; b.maxLife = life;
      b.traveled = 0; b.totalTraveled = 0; b.pendingAdvance = 0;
      b.ownerId = ownerId; b.pierceLeft = pierce;
      b.bounceLeft = pierce === 0 ? bounces : 0;
      b.bounceRetention = 1; b.explosionRadius = 0; b.clusterCount = 0; b.style = 0;
      b.terrainDamageBonus = terrainDamageBonus; b.blightMultiplier = blightMultiplier;
      b.slashWidth = 0; b.slashAngle = 0; b.afterimage = false; b.fromDrone = false;
      b.bounces = 0; b.momentumBoosted = false;
      b.gale = false; b.galeCells.clear(); b.distanceLeft = Infinity; b.replay = null;
      b.burrowerGroupId = 0; b.burrowerDrilling = false; b.burrowerDrillDist = 0;
      b.burrowerDrilledCells = 0; b.burrowerMinesPlaced = 0; b.burrowerLastMineDist = -999;
      b.freezeRocket = false; b.vacuumPellet = false; b.napalmSpray = false; b.cryoSpray = false;
      this.telemetry.bulletBounceHistogram[0]++;
      return true;
    });
  }

  updateBullets(dt: number): void {
    this.revolver.update(dt);
    this.freeze.update(dt);
    this.rail.update(dt);
    this.napalm.fuelLife = this.stats.napalmFuelLife;
    this.napalm.patchRadius = this.stats.napalmRadius;
    this.napalm.update(dt, this.creatures, this.late);
    this.circuit.update(dt);
    this.overcharge.update(dt, {
      creatures: this.creatures,
      late: this.late,
      onBlast: (x, y, radius, damage, terrainBonus, ownerId, blightMultiplier, halfDamage) => {
        const radCells = radius / this.world.cellSize;
        this.currentOwnerId = ownerId;
        this.damageBlast(
          { damage, terrainDamageBonus: terrainBonus, blightMultiplier, ownerId },
          x,
          y,
          0,
          0,
          radCells,
          halfDamage,
        );
        this.currentOwnerId = 0;
        this.creatures?.explode(x, y, radius, damage);
        this.late?.explode(x, y, radius, damage);
        this.napalm.igniteAt(x, y, radius, ownerId);
        this.events.onExplosion?.(x, y, radius, damage, true);
      },
      onChainCell: (cx, cy, x, y, damage, terrainBonus, ownerId, blightMultiplier, dx, dy, halfDamage) => {
        const w = this.world;
        if (!w.inBounds(cx, cy)) return;
        const ci = cy * w.width + cx;
        const isCore = w.coreId[ci] > 0;
        const isBlight = w.isBlightAt(cx, cy);
        let dmg = damage + w.breachBonus(cx, cy, terrainBonus) + (isCore ? this.stats.coreDamageBonus * (halfDamage ? 0.5 : 1) : 0);
        if (isBlight && blightMultiplier > 1) dmg = halfDamage ? dmg * blightMultiplier : Math.round(dmg * blightMultiplier);
        this.currentOwnerId = ownerId;
        const res = w.damage(cx, cy, dmg, true, dx, dy, halfDamage);
        this.currentOwnerId = 0;
        if (res > 0) {
          this.napalm.igniteAt(x, y, 4, ownerId);
          this.events.onImpact?.(x, y, 0, 0, cx, cy, res, false, ownerId);
        }
      },
      onChainSub: (sx, sy, x, y, damage, terrainBonus, ownerId, blightMultiplier, dx, dy, halfDamage) => {
        const w = this.world;
        if (!w.subInBounds(sx, sy)) return;
        const isBlight = w.isBlightSubAt(sx, sy);
        let dmg = damage + w.breachBonusSub(sx, sy, terrainBonus);
        if (isBlight && blightMultiplier > 1) dmg = halfDamage ? dmg * blightMultiplier : Math.round(dmg * blightMultiplier);
        this.currentOwnerId = ownerId;
        const res = w.damageSub(sx, sy, dmg, true, dx, dy, halfDamage);
        this.currentOwnerId = 0;
        if (res > 0) {
          this.napalm.igniteAt(x, y, 4, ownerId);
          this.events.onImpact?.(x, y, 0, 0, sx >> 1, sy >> 1, res, true, ownerId);
        }
      },
      onChainCreature: (c, x, y, damage) => {
        this.creatures?.damageCreature(c, damage, x, y);
        this.napalm.igniteAt(x, y, 4, 0);
        this.events.onCreatureHit?.(x, y, 0, 0);
      },
      onChainEncounter: (enc, x, y, damage, ownerId) => {
        this.late?.damageEncounter(enc, damage);
        this.napalm.igniteAt(x, y, 4, ownerId);
        this.events.onCreatureHit?.(x, y, 0, 0);
      },
    });
    this.shuriken.update(dt, this.targets);
    const items = this.bullets.items;
    for (let i = 0; i < items.length; i++) {
      const b = items[i];
      if (b.active) this.updateBullet(b, dt);
    }
  }

  /** Throw one star from (x, y) along (dx, dy), shaped by the thrower's stats and tree. */
  private throwShuriken(s: Soldier, x: number, y: number, dx: number, dy: number): void {
    const sh = this.shuriken.acquire();
    if (!sh) return;
    const st = this.stats;
    const scale = s.damageScale;
    sh.x = x;
    sh.y = y;
    sh.dx = dx;
    sh.dy = dy;
    sh.speed = SHURIKEN.speed * st.globalBulletSpeedMult * s.mods.bulletSpeedMult;
    sh.life = SHURIKEN.lifetime;
    sh.points = st.shurikenPoints;
    sh.halfDamage = scale < 1;
    const round = (v: number): number => (sh.halfDamage ? v : Math.max(1, Math.round(v)));
    const impact = (st.shurikenDamage + st.globalDamageBonus + s.mods.damageBonus) * scale;
    sh.damage = round(impact);
    sh.shardDamage = round(impact * st.shurikenShardRatio);
    sh.terrainDamageBonus = s.mods.terrainDamageBonus * scale;
    sh.blightMultiplier = s.mods.blightMult;
    sh.sizeScale = s.projectileScale;
    sh.ownerId = s.id;
    sh.kind = s.mutation === "fractal_star" ? "fractal" : s.mutation === "razor_bloom" ? "razor" : "standard";
    sh.maxFuse = sh.kind === "razor" ? st.razorGrindTime : st.shurikenFuse;
    sh.miniShards = st.fractalShards;
    sh.fractalMult = st.fractalDamageMult;
    sh.grindDamage = sh.kind === "razor" ? round(impact * RAZOR_BLOOM.tickRatio * st.razorDamageMult) : 0;
    sh.rotation = Math.atan2(dy, dx);
    sh.spinDir = this.rng.next() < 0.5 ? -1 : 1;
  }

  /** Impact or grind damage from a star on terrain subcell (sx, sy). */
  private shurikenTerrainHit(sh: Shuriken, sx: number, sy: number, x: number, y: number, dx: number, dy: number, damage: number): 0 | 1 | 2 {
    const w = this.world;
    if (!w.subInBounds(sx, sy)) return 0;
    const cx = sx >> 1;
    const cy = sy >> 1;
    const ci = cy * w.width + cx;
    if (w.boundary[ci] !== 0) return 0;
    const isSub = w.health[ci] === 0;
    const isCore = !isSub && w.coreId[ci] > 0;
    const isBlight = isSub ? w.isBlightSubAt(sx, sy) : w.isBlightAt(cx, cy);
    let dmg = damage + w.breachBonusSub(sx, sy, sh.terrainDamageBonus) + (isCore ? this.stats.coreDamageBonus * (sh.halfDamage ? 0.5 : 1) : 0);
    if (isBlight && sh.blightMultiplier > 1) dmg *= sh.blightMultiplier;
    if (!sh.halfDamage) dmg = Math.max(1, Math.round(dmg));
    this.currentOwnerId = sh.ownerId;
    const res = w.damageSub(sx, sy, dmg, true, dx, dy, sh.halfDamage);
    this.currentOwnerId = 0;
    if (res > 0) this.napalm.igniteAt(x, y, 4, sh.ownerId);
    this.events.onImpact?.(x, y, -dx, -dy, cx, cy, res, isSub, sh.ownerId);
    return res;
  }

  /** Razor Bloom grind tick on the creature or enemy a star is lodged in. */
  private shurikenGrindHost(sh: Shuriken, host: object, damage: number): void {
    if (this.isEncounterKey(host)) {
      this.late?.damageEncounter(host, damage);
    } else if (this.isCreatureKey(host)) {
      this.creatures?.damageCreature(host, damage, sh.x, sh.y);
    } else if (this.targets) {
      // Anything else (Wardens, fixtures, gold blocks): strike it along the stuck normal.
      const ox = sh.x + sh.nx * 6;
      const oy = sh.y + sh.ny * 6;
      if (this.targets.raycast(ox, oy, -sh.nx, -sh.ny, 12) >= 0 && this.targets.targetKey === host) {
        this.targets.applyHit(damage, sh.x, sh.y);
      } else {
        return;
      }
    }
    this.events.onCreatureHit?.(sh.x, sh.y, sh.nx, sh.ny);
  }

  /** One shard of a shattered star: a short, fast steel sliver that deals the secondary damage. */
  private spawnShurikenShard(sh: Shuriken, x: number, y: number, dx: number, dy: number): void {
    const b = this.spawnBullet(x, y, dx, dy, SHURIKEN.shardSpeed, 0, SHURIKEN.shardLife, 0, sh.ownerId, 0, 0, 0, 0, sh.sizeScale, 1);
    if (!b) return;
    b.shard = true;
    b.damage = sh.shardDamage;
    b.halfDamage = sh.halfDamage;
    b.terrainDamageBonus = sh.terrainDamageBonus * 0.5;
    b.blightMultiplier = sh.blightMultiplier;
    b.bounceLeft = 0;
  }

  private isEncounterKey(k: object | null): k is Encounter {
    return k !== null && "sector" in k && "id" in k && "kind" in k;
  }

  private isCreatureKey(k: object | null): k is Creature {
    return k !== null && "kind" in k && (k.kind === "flower" || k.kind === "worm" || k.kind === "specimen");
  }

  private findCreatureNear(x: number, y: number, maxR = 14) {
    if (!this.creatures) return null;
    const r2 = maxR * maxR;
    for (const f of this.creatures.flowers) {
      if (f.hp > 0 && (f.hx - x) ** 2 + (f.hy - y) ** 2 <= r2) return f;
    }
    for (const w of this.creatures.worms) {
      if (w.hp > 0 && (w.seg[0] - x) ** 2 + (w.seg[1] - y) ** 2 <= r2) return w;
    }
    for (const s of this.creatures.specimens) {
      if (s.free && s.hp > 0 && (s.x - x) ** 2 + (s.y - y) ** 2 <= r2) return s;
    }
    return null;
  }

  /** Swept bullet update: supports pierce, ordinary ricochets and detonation. */
  updateBullet(b: Bullet, dt: number): void {
    b.life -= dt;
    if (b.life <= 0) {
      if (b.napalmSpray) {
        this.napalm.placeGroundPatch(b.ownerId, b.x, b.y, b.damage, b.terrainDamageBonus, b.blightMultiplier, b.sizeScale, b.halfDamage);
      } else if (b.explosionRadius > 0) {
        this.detonateRocket(b, b.x, b.y, -b.dx, -b.dy, Math.floor(b.x / this.world.cellSize), Math.floor(b.y / this.world.cellSize));
      }
      this.finishBullet(b);
      return;
    }

    if (b.style === 3 && !b.gale) {
      this.updateStationarySlash(b);
      return;
    }

    steerHomingBullet(b, dt, this.world, this.creatures, this.late, this.stats.homingRange, this.stats.homingTurnRate);
    let remDist = Math.min(b.distanceLeft, b.speed * dt + b.pendingAdvance);
    if(remDist<=1e-6){this.finishBullet(b);return;}
    b.pendingAdvance = 0;
    const w = this.world;
    const cs = w.cellSize;
    const ss = w.subCellSize;
    let curX = b.x;
    let curY = b.y;
    let guard = 0;

    const maxContacts = b.circuit ? CIRCUIT.maxStepContacts : 8;
    while (remDist > 1e-4 && guard++ < maxContacts) {
      if (b.circuit && b.circuitPhase !== "flight") {
        if (b.circuitPhase === "center1") {
          const dx = b.circuitMidX - curX;
          const dy = b.circuitMidY - curY;
          const dist = Math.hypot(dx, dy);
          if (dist <= 1e-6) {
            b.circuitPhase = "center2";
          } else {
            const step = Math.min(dist, remDist, b.distanceLeft);
            const reached = step + 1e-6 >= dist;
            const nx = reached ? b.circuitMidX : curX + (dx / dist) * step;
            const ny = reached ? b.circuitMidY : curY + (dy / dist) * step;
            this.recordCircuitSegment(b, curX, curY, nx, ny, step);
            remDist -= step;
            b.distanceLeft = Math.max(0, b.distanceLeft - step);
            b.traveled += step;
            b.totalTraveled += step;
            curX = nx;
            curY = ny;
            b.circuitPrevX = curX;
            b.circuitPrevY = curY;
            if (b.distanceLeft <= 1e-6) {
              b.x = curX;
              b.y = curY;
              this.finishBullet(b);
              return;
            }
            if (reached) {
              b.circuitPhase = "center2";
            } else {
              b.dx = dx / dist;
              b.dy = dy / dist;
              break;
            }
          }
        }
        if (b.circuitPhase === "center2") {
          const dx = b.circuitCenterX - curX;
          const dy = b.circuitCenterY - curY;
          const dist = Math.hypot(dx, dy);
          if (dist <= 1e-6) {
            b.dx = b.circuitOutDx;
            b.dy = b.circuitOutDy;
            b.circuitPhase = "exit";
          } else {
            const step = Math.min(dist, remDist, b.distanceLeft);
            const reached = step + 1e-6 >= dist;
            const nx = reached ? b.circuitCenterX : curX + (dx / dist) * step;
            const ny = reached ? b.circuitCenterY : curY + (dy / dist) * step;
            this.recordCircuitSegment(b, curX, curY, nx, ny, step);
            remDist -= step;
            b.distanceLeft = Math.max(0, b.distanceLeft - step);
            b.traveled += step;
            b.totalTraveled += step;
            curX = nx;
            curY = ny;
            b.circuitPrevX = curX;
            b.circuitPrevY = curY;
            if (b.distanceLeft <= 1e-6) {
              b.x = curX;
              b.y = curY;
              this.finishBullet(b);
              return;
            }
            if (reached) {
              b.dx = b.circuitOutDx;
              b.dy = b.circuitOutDy;
              b.circuitPhase = "exit";
            } else {
              b.dx = dx / dist;
              b.dy = dy / dist;
              break;
            }
          }
        }
        if (b.circuitPhase === "exit") {
          b.dx = b.circuitOutDx;
          b.dy = b.circuitOutDy;
          if (b.circuitExitLeft <= 1e-6) {
            b.circuitPhase = "flight";
          } else {
            const step = Math.min(b.circuitExitLeft, remDist, b.distanceLeft);
            const nx = curX + b.dx * step;
            const ny = curY + b.dy * step;
            this.recordCircuitSegment(b, curX, curY, nx, ny, step);
            remDist -= step;
            b.distanceLeft = Math.max(0, b.distanceLeft - step);
            b.traveled += step;
            b.totalTraveled += step;
            b.circuitExitLeft = Math.max(0, b.circuitExitLeft - step);
            curX = nx;
            curY = ny;
            b.circuitPrevX = curX;
            b.circuitPrevY = curY;
            if (b.distanceLeft <= 1e-6) {
              b.x = curX;
              b.y = curY;
              this.finishBullet(b);
              return;
            }
            if (b.circuitExitLeft <= 1e-6) {
              b.circuitPhase = "flight";
            } else {
              break;
            }
          }
        }
        if (remDist <= 1e-4) break;
      }

      // Fine-grid traversal: sees normal cells and 50% pink sub-pixels alike.
      const terrainHit = gridRaycast(w.subSolidQuery, ss, curX, curY, b.dx, b.dy, remDist, hit);
      // Creatures in front of the terrain hit take the shot instead.
      if (this.targets) {
        const ct = this.targets.raycast(
          curX,
          curY,
          b.dx,
          b.dy,
          terrainHit ? hit.t : remDist,
          b.circuit ? b.circuitHitTargets : undefined,
        );
        if (ct >= 0) {
          const ix = curX + b.dx * ct;
          const iy = curY + b.dy * ct;
          if (b.circuit) {
            this.recordCircuitSegment(b, curX, curY, ix, iy, ct);
            const k = this.targets.targetKey ?? this.targets;
            b.circuitHitTargets.add(k);
            this.targets.applyHit(b.damage, ix, iy);
            this.napalm.igniteAt(ix, iy, 4, b.ownerId);
            this.events.onCreatureHit?.(ix, iy, -b.dx, -b.dy);
            remDist -= ct;
            b.distanceLeft = Math.max(0, b.distanceLeft - ct);
            b.traveled += ct;
            b.totalTraveled += ct;
            curX = ix;
            curY = iy;
            b.circuitPrevX = curX;
            b.circuitPrevY = curY;
            if (b.pierceLeft <= 0 || b.distanceLeft <= 1e-6) {
              b.x = curX;
              b.y = curY;
              this.finishBullet(b);
              return;
            }
            b.pierceLeft--;
            continue;
          }
          if(!this.recordSegment(b,curX,curY,ix,iy))return;
          if (b.napalmSpray) {
            const k = this.targets.targetKey ?? null;
            const enc = this.isEncounterKey(k) ? k : null;
            const cr = !enc ? (this.isCreatureKey(k) ? k : this.findCreatureNear(ix, iy, 16)) : null;
            if (enc) this.napalm.placeEncounterPatch(b.ownerId, enc, ix, iy, b.damage, b.terrainDamageBonus, b.blightMultiplier, b.sizeScale, b.halfDamage);
            else if (cr) this.napalm.placeCreaturePatch(b.ownerId, cr, ix, iy, b.damage, b.terrainDamageBonus, b.blightMultiplier, b.sizeScale, b.halfDamage);
            else this.napalm.placeGroundPatch(b.ownerId, ix, iy, b.damage, b.terrainDamageBonus, b.blightMultiplier, b.sizeScale, b.halfDamage);
          } else if (b.cryoSpray) {
            const k = this.targets.targetKey ?? null;
            const enc = this.isEncounterKey(k) ? k : null;
            const cr = !enc ? (this.isCreatureKey(k) ? k : this.findCreatureNear(ix, iy, 16)) : null;
            if (enc) this.freeze.freezeCreature(enc, this.stats.cryoDuration);
            else if (cr) this.freeze.freezeCreature(cr, this.stats.cryoDuration);
          } else if (b.overcharge) {
            const k = this.targets.targetKey ?? null;
            const enc = this.isEncounterKey(k) ? k : null;
            const cr = !enc ? (this.isCreatureKey(k) ? k : this.findCreatureNear(ix, iy, 16)) : null;
            const charge = enc ? this.overcharge.chargeEncounter(enc, b.ownerId, b.overchargePower)
              : cr ? this.overcharge.chargeCreature(cr, b.ownerId, b.overchargePower) : null;
            if (charge) {
              charge.sizeScale = b.sizeScale;
              charge.halfDamage = b.halfDamage;
            }
          } else if (b.explosionRadius > 0) {
            this.detonateRocket(b, ix, iy, -b.dx, -b.dy, Math.floor(ix / cs), Math.floor(iy / cs));
          } else {
            this.targets.applyHit(b.damage, ix, iy);
            this.napalm.igniteAt(ix, iy, 4, b.ownerId);
            if (b.fromDrone) this.drones.usefulHits++;
            this.events.onCreatureHit?.(ix, iy, -b.dx, -b.dy);
          }
          this.finishBullet(b);
          return;
        }
      }
      if (b.gale) {
        const length = terrainHit ? hit.t : remDist;
        // Sweep the full crescent width, even when the center passes through air.
        // Sampling is at half-cell spacing and every cell can take damage once.
        for (let d = 0; d <= length; d += ss / 2) {
          this.cleaveSlashSides(b, Math.floor((curX+b.dx*d)/ss), Math.floor((curY+b.dy*d)/ss), -b.dx, -b.dy);
        }
      }
      if (terrainHit) {
        if(!this.recordSegment(b,curX,curY,hit.x,hit.y))return;
        const hcx = hit.cx >> 1;
        const hcy = hit.cy >> 1;

        const protectedHit = w.inBounds(hcx,hcy) && w.boundary[hcy*w.width+hcx] !== 0;
        const canReflect = b.style === 0 && b.pierceLeft <= 0 && b.bounceLeft > 0;
        const canExplode = b.explosionRadius > 0 && b.burrowerGroupId === 0 && !b.freezeRocket;
        if (protectedHit && !canReflect && !canExplode) {
          this.finishBullet(b);
          return;
        }

        // Napalm Garden spray: place unlit fuel on terrain without damaging or igniting.
        if (b.napalmSpray) {
          if (w.inBounds(hcx, hcy)) {
            const isSub = w.health[hcy * w.width + hcx] === 0;
            if (isSub) this.napalm.placeSubPatch(b.ownerId, hit.cx, hit.cy, hit.x, hit.y, b.damage, b.terrainDamageBonus, b.blightMultiplier, b.sizeScale, b.halfDamage);
            else this.napalm.placeCellPatch(b.ownerId, hcx, hcy, hit.x, hit.y, b.damage, b.terrainDamageBonus, b.blightMultiplier, b.sizeScale, b.halfDamage);
          }
          this.finishBullet(b);
          return;
        }

        // Cryospray mist: freeze terrain without dealing damage or igniting fuel/fire.
        if (b.cryoSpray) {
          if (w.inBounds(hcx, hcy)) {
            if (w.health[hcy * w.width + hcx] === 0) this.freeze.freezeSubCell(hit.cx, hit.cy, b.ownerId, this.stats.cryoDuration);
            else this.freeze.freezeCell(hcx, hcy, b.ownerId, this.stats.cryoDuration);
          }
          this.finishBullet(b);
          return;
        }

        // Overcharge Conductor charging round: zero direct damage, max 1 stack per distinct terrain target.
        if (b.overcharge) {
          if (!w.inBounds(hcx, hcy)) {
            this.finishBullet(b);
            return;
          }
          const ci = hcy * w.width + hcx;
          const isSubOc = w.health[ci] === 0;
          const targetKey = isSubOc ? (w.width * w.height + hit.cy * w.subWidth + hit.cx) : ci;
          const alreadyCharged = b.overchargeHitCells.has(targetKey);
          if (!alreadyCharged) {
            b.overchargeHitCells.add(targetKey);
            if (isSubOc) {
              const charge = this.overcharge.chargeSubCell(hit.cx, hit.cy, b.ownerId, b.overchargePower, b.blightMultiplier, b.overchargeTerrainBonus);
              if (charge) {
                charge.sizeScale = b.sizeScale;
                charge.halfDamage = b.halfDamage;
              }
            } else {
              const charge = this.overcharge.chargeCell(hcx, hcy, b.ownerId, b.overchargePower, b.blightMultiplier, b.overchargeTerrainBonus);
              if (charge) {
                charge.sizeScale = b.sizeScale;
                charge.halfDamage = b.halfDamage;
              }
            }
          }
          if (w.mat[ci] === MAT.door) {
            const door = w.doors[w.doorId[ci] - 1];
            if (door && !door.open) {
              this.finishBullet(b);
              return;
            }
          }
          if (!alreadyCharged && b.pierceLeft <= 0) {
            this.finishBullet(b);
            return;
          }
          if (!alreadyCharged) b.pierceLeft--;

          const S = isSubOc ? ss : cs;
          const gx = isSubOc ? hit.cx : hcx;
          const gy = isSubOc ? hit.cy : hcy;
          let distToExit = hit.t + S * 1.5;
          if (Math.abs(b.dx) > 1e-8) {
            const exitX = (b.dx > 0 ? gx + 1 : gx) * S;
            const tx = (exitX - curX) / b.dx;
            if (tx >= hit.t - 1e-6) distToExit = Math.min(distToExit, Math.max(hit.t + 1e-3, tx + 1e-3));
          }
          if (Math.abs(b.dy) > 1e-8) {
            const exitY = (b.dy > 0 ? gy + 1 : gy) * S;
            const ty = (exitY - curY) / b.dy;
            if (ty >= hit.t - 1e-6) distToExit = Math.min(distToExit, Math.max(hit.t + 1e-3, ty + 1e-3));
          }
          const stepPast = Math.max(hit.t + 1e-3, distToExit);
          if (stepPast > remDist) {
            b.x = curX + b.dx * remDist;
            b.y = curY + b.dy * remDist;
            b.traveled += remDist;
            b.totalTraveled += remDist;
            b.distanceLeft = Math.max(0, b.distanceLeft - remDist);
            return;
          }
          b.distanceLeft = Math.max(0, b.distanceLeft - stepPast);
          b.traveled += stepPast;
          b.totalTraveled += stepPast;
          remDist -= stepPast;
          curX += b.dx * stepPast;
          curY += b.dy * stepPast;
          continue;
        }

        // Circuit Runner laser shot: centers on impacted block and turns 90° (non-reversing cardinal).
        if (b.circuit) {
          if (!w.inBounds(hcx, hcy)) {
            this.recordCircuitSegment(b, curX, curY, hit.x, hit.y, hit.t);
            b.distanceLeft = Math.max(0, b.distanceLeft - hit.t);
            b.x = hit.x;
            b.y = hit.y;
            this.finishBullet(b);
            return;
          }
          this.recordCircuitSegment(b, curX, curY, hit.x, hit.y, hit.t);
          remDist -= hit.t;
          b.distanceLeft = Math.max(0, b.distanceLeft - hit.t);
          b.traveled += hit.t;
          b.totalTraveled += hit.t;
          curX = hit.x;
          curY = hit.y;
          b.circuitPrevX = curX;
          b.circuitPrevY = curY;
          if (b.distanceLeft <= 1e-6) {
            b.x = curX;
            b.y = curY;
            this.finishBullet(b);
            return;
          }

          const ci = hcy * w.width + hcx;
          const isSubC = w.health[ci] === 0;
          const targetKey = isSubC ? (w.width * w.height + hit.cy * w.subWidth + hit.cx) : ci;
          if (b.circuitHitKeys.has(targetKey)) {
            const S = isSubC ? ss : cs;
            const gx = isSubC ? hit.cx : hcx;
            const gy = isSubC ? hit.cy : hcy;
            let distToExit = S * 1.5;
            if (Math.abs(b.dx) > 1e-8) {
              const exitX = (b.dx > 0 ? gx + 1 : gx) * S;
              const tx = (exitX - curX) / b.dx;
              if (tx >= -1e-6) distToExit = Math.min(distToExit, Math.max(1e-3, tx + 1e-3));
            }
            if (Math.abs(b.dy) > 1e-8) {
              const exitY = (b.dy > 0 ? gy + 1 : gy) * S;
              const ty = (exitY - curY) / b.dy;
              if (ty >= -1e-6) distToExit = Math.min(distToExit, Math.max(1e-3, ty + 1e-3));
            }
            const stepOut = Math.min(remDist, b.distanceLeft, Math.max(1e-3, distToExit));
            const ox = curX + b.dx * stepOut;
            const oy = curY + b.dy * stepOut;
            this.recordCircuitSegment(b, curX, curY, ox, oy, stepOut);
            remDist -= stepOut;
            b.distanceLeft = Math.max(0, b.distanceLeft - stepOut);
            b.traveled += stepOut;
            b.totalTraveled += stepOut;
            curX = ox;
            curY = oy;
            b.circuitPrevX = curX;
            b.circuitPrevY = curY;
            if (b.distanceLeft <= 1e-6) {
              b.x = curX;
              b.y = curY;
              this.finishBullet(b);
              return;
            }
            if (remDist <= 1e-4) break;
            continue;
          }

          const inDx = b.dx;
          const inDy = b.dy;
          b.circuitHitKeys.add(targetKey);
          const isCoreC = w.coreId[ci] > 0;
          const isBlightC = isSubC ? w.isBlightSubAt(hit.cx, hit.cy) : w.isBlightAt(hcx, hcy);
          let hitDmgC = b.damage + w.breachBonusSub(hit.cx, hit.cy, b.terrainDamageBonus) + (isCoreC ? this.stats.coreDamageBonus * (b.halfDamage ? 0.5 : 1) : 0);
          if (isBlightC && b.blightMultiplier > 1) hitDmgC = b.halfDamage ? hitDmgC * b.blightMultiplier : Math.round(hitDmgC * b.blightMultiplier);
          this.currentOwnerId = b.ownerId;
          const resC = w.damageSub(hit.cx, hit.cy, hitDmgC, true, b.dx, b.dy, b.halfDamage);
          this.currentOwnerId = 0;
          if (resC > 0) this.napalm.igniteAt(hit.x, hit.y, 4, b.ownerId);
          this.events.onImpact?.(hit.x, hit.y, hit.nx, hit.ny, hcx, hcy, resC, isSubC, b.ownerId);

          if (w.mat[ci] === MAT.door) {
            const door = w.doors[w.doorId[ci] - 1];
            if (door && !door.open) {
              b.x = curX;
              b.y = curY;
              this.finishBullet(b);
              return;
            }
          }
          if (b.pierceLeft <= 0) {
            b.x = curX;
            b.y = curY;
            this.finishBullet(b);
            return;
          }
          b.pierceLeft--;

          const centerX = isSubC ? (hit.cx + 0.5) * ss : (hcx + 0.5) * cs;
          const centerY = isSubC ? (hit.cy + 0.5) * ss : (hcy + 0.5) * cs;
          const horizPrimary = Math.abs(inDx) >= Math.abs(inDy);
          b.circuitMidX = horizPrimary ? centerX : curX;
          b.circuitMidY = horizPrimary ? curY : centerY;
          b.circuitCenterX = centerX;
          b.circuitCenterY = centerY;
          const [outDx, outDy] = chooseOutgoingCardinal(inDx, inDy, this.rng);
          b.circuitOutDx = outDx;
          b.circuitOutDy = outDy;
          b.circuitExitLeft = (isSubC ? ss : cs) * 0.5 + 1e-3;
          b.circuitPhase = "center1";
          continue;
        }

        // Burrower rocket: drill through terrain, drop mines along drilled path, detonate all together.
        if (b.burrowerGroupId > 0) {
          const insideB = w.inBounds(hcx, hcy);
          const cellIdxB = hcy * w.width + hcx;
          if (!insideB) {
            this.detonateRocket(b, hit.x, hit.y, hit.nx, hit.ny, hcx, hcy);
            this.finishBullet(b);
            return;
          }
          if (w.mat[cellIdxB] === MAT.door) {
            const door = w.doors[w.doorId[cellIdxB] - 1];
            if (door && !door.open) {
              this.currentOwnerId = b.ownerId;
              w.damage(hcx, hcy, b.damage, true, b.dx, b.dy);
              this.currentOwnerId = 0;
              if (!door.open) {
                this.detonateRocket(b, hit.x, hit.y, hit.nx, hit.ny, hcx, hcy);
                this.finishBullet(b);
                return;
              }
            }
          }
          b.burrowerDrilling = true;
          const isSubB = w.health[cellIdxB] === 0;
          const drillDmg = Math.max(1, Math.round(b.damage * BURROWER.drillDamageRatio + w.breachBonusSub(hit.cx, hit.cy, b.terrainDamageBonus)));
          this.currentOwnerId = b.ownerId;
          const drillRes = w.damageSub(hit.cx, hit.cy, drillDmg, true, b.dx, b.dy);
          this.currentOwnerId = 0;
          this.events.onImpact?.(hit.x, hit.y, hit.nx, hit.ny, hcx, hcy, drillRes, isSubB, b.ownerId);
          b.burrowerDrilledCells++;

          if (b.burrowerMinesPlaced < b.clusterCount && (b.burrowerMinesPlaced === 0 || b.burrowerDrillDist - b.burrowerLastMineDist >= BURROWER.mineSpacing)) {
            this.burrower.placeMine(
              b.burrowerGroupId, b.ownerId, hit.x, hit.y,
              b.damage, b.explosionRadius, b.terrainDamageBonus, b.blightMultiplier, b.burrowerMinesPlaced,
            );
            b.burrowerMinesPlaced++;
            b.burrowerLastMineDist = b.burrowerDrillDist;
          }

          const stepPast = isSubB ? ss * 1.05 : cs * 1.05;
          b.burrowerDrillDist += hit.t + stepPast;
          remDist -= Math.min(remDist, hit.t + stepPast);
          curX = hit.x + b.dx * stepPast;
          curY = hit.y + b.dy * stepPast;

          if (b.burrowerDrilledCells >= this.stats.burrowerDrillCells || b.burrowerDrillDist >= this.stats.burrowerDrillDist || !w.inBounds(Math.floor(curX / cs), Math.floor(curY / cs))) {
            this.detonateRocket(b, curX, curY, hit.nx, hit.ny, Math.floor(curX / cs), Math.floor(curY / cs));
            this.finishBullet(b);
            return;
          }
          continue;
        }

        // Rocket / explosive projectile detonates on impact!
        if (b.explosionRadius > 0) {
          this.detonateRocket(b, hit.x, hit.y, hit.nx, hit.ny, hcx, hcy);
          this.finishBullet(b);
          return;
        }

        const inside = w.inBounds(hcx, hcy);
        const cellIdx = hcy * w.width + hcx;
        const isSub = inside && w.health[cellIdx] === 0;
        // Flames don't chip fresh or burning rubble: they set it alight and splash
        // out. Burnt-out (charred) rubble takes the hit like any other block.
        const flameOnRubble = b.style === 4 && isSub && w.isRubbleSub(hit.cy * w.subWidth + hit.cx);
        if (flameOnRubble && this.events.onFlameHit?.(hit.cx, hit.cy, hit.x, hit.y, hit.nx, hit.ny, b.sizeScale)) {
          this.finishBullet(b);
          return;
        }
        const isCore = inside && !isSub && w.coreId[cellIdx] > 0;
        const isBlight = isSub ? w.isBlightSubAt(hit.cx, hit.cy) : w.isBlightAt(hcx, hcy);
        let hitDmg = b.damage + w.breachBonusSub(hit.cx, hit.cy, b.terrainDamageBonus) + (isCore ? this.stats.coreDamageBonus * (b.halfDamage ? 0.5 : 1) : 0);
        if (isBlight && b.blightMultiplier > 1) {
          hitDmg = b.halfDamage ? hitDmg * b.blightMultiplier : Math.round(hitDmg * b.blightMultiplier);
        }
        // Terrain stores integer health. Round retained pellet damage explicitly
        // instead of allowing typed-array truncation to round damage upward.
        if (b.bounceRetention < 1 && !b.halfDamage) hitDmg = Math.max(1, Math.round(hitDmg));
        const beforeHp = isSub ? w.subHealth[hit.cy * w.subWidth + hit.cx] : inside ? w.health[cellIdx] : 0;
        const galeKey = isSub ? w.width*w.height+hit.cy*w.subWidth+hit.cx : cellIdx;
        const alreadyHit = b.gale && b.galeCells.has(galeKey);
        if(b.gale)b.galeCells.add(galeKey);
        this.currentOwnerId = b.ownerId;
        const result = alreadyHit ? 1 : w.damageSub(hit.cx, hit.cy, hitDmg, true, b.dx, b.dy, b.halfDamage);
        this.currentOwnerId = 0;
        if (result > 0) this.napalm.igniteAt(hit.x, hit.y, 4, b.ownerId);
        const afterHp = isSub ? w.subHealth[hit.cy * w.subWidth + hit.cx] : inside ? w.health[cellIdx] : 0;
        if (b.momentumBoosted) this.telemetry.katanaBoostedDamage += Math.max(0, beforeHp - afterHp);
        if (b.fromDrone && result > 0) this.drones.usefulHits++;
        this.events.onImpact?.(hit.x, hit.y, hit.nx, hit.ny, hcx, hcy, result, isSub, b.ownerId);
        if (b.style === 4 && !flameOnRubble) this.events.onFlameHit?.(hit.cx, hit.cy, hit.x, hit.y, hit.nx, hit.ny, b.sizeScale);

        // Katana slashes cleave adjacent subcells across the slash arc width!
        if (b.style === 3 && b.slashWidth > 0) {
          this.cleaveSlashSides(b, hit.cx, hit.cy, hit.nx, hit.ny);
        }

        // Reflect ordinary rounds only. Normal offsets clear the face even at
        // t=0; the per-update guard bounds corner/embedded-shot processing.
        // Reflect even when this impact destroys the surface: its normal was
        // captured before damage changed the world.
        if (b.style === 0 && b.pierceLeft <= 0 && b.bounceLeft > 0) {
          const dot = b.dx * hit.nx + b.dy * hit.ny;
          b.dx -= 2 * dot * hit.nx;
          b.dy -= 2 * dot * hit.ny;
          b.bounceLeft--;
          this.telemetry.bulletRicochets++;
          this.telemetry.bulletBounceHistogram[Math.min(8,b.bounces)]--;
          b.bounces++;
          this.telemetry.bulletBounceHistogram[Math.min(8,b.bounces)]++;
          b.damage *= b.bounceRetention;
          b.terrainDamageBonus *= b.bounceRetention;
          b.totalTraveled += hit.t;
          b.traveled = 0;
          remDist -= hit.t;
          curX = hit.x + hit.nx * 1e-3;
          curY = hit.y + hit.ny * 1e-3;
          this.events.onBulletRicochet?.(hit.x, hit.y, hit.nx, hit.ny);
          continue;
        }

        // An unopened world gate remains authoritative for a flying crescent.
        const door = inside ? w.doors[w.doorId[cellIdx]-1] : undefined;
        if(b.gale && door?.gate && !door.open){this.finishBullet(b);return;}

        // Piercing and other ammunition still stop at the world border.
        if (result === 0 || b.pierceLeft <= 0) {
          this.finishBullet(b);
          return;
        }

        // Pierce! Step past the impacted cell and continue along the ray.
        b.pierceLeft--;
        const S = isSub ? ss : cs;
        const targetX = isSub ? hit.cx : hcx;
        const targetY = isSub ? hit.cy : hcy;

        let distToExit = hit.t + S * 1.05;
        if (Math.abs(b.dx) > 1e-6) {
          const exitX = (b.dx > 0 ? targetX + 1 : targetX) * S;
          const tx = (exitX - curX) / b.dx;
          if (tx > hit.t) distToExit = Math.min(distToExit, tx + 0.5);
        }
        if (Math.abs(b.dy) > 1e-6) {
          const exitY = (b.dy > 0 ? targetY + 1 : targetY) * S;
          const ty = (exitY - curY) / b.dy;
          if (ty > hit.t) distToExit = Math.min(distToExit, ty + 0.5);
        }

        const stepPast = b.gale ? Math.min(remDist, Math.max(0.5,distToExit)) : Math.max(0.5,distToExit);
        if(!this.recordSegment(b,hit.x,hit.y,curX+b.dx*stepPast,curY+b.dy*stepPast))return;
        b.distanceLeft=Math.max(0,b.distanceLeft-stepPast);
        b.traveled += stepPast;
        b.totalTraveled += stepPast;
        remDist -= stepPast;
        curX += b.dx * stepPast;
        curY += b.dy * stepPast;
        if (!this.world.inBounds(Math.floor(curX / cs), Math.floor(curY / cs))) {
          this.finishBullet(b);
          return;
        }
        continue;
      }

      // No hit along the remaining segment.
      if (b.circuit) {
        this.recordCircuitSegment(b, curX, curY, hit.x, hit.y, remDist);
        b.circuitPrevX = hit.x;
        b.circuitPrevY = hit.y;
      }
      if(!this.recordSegment(b,curX,curY,hit.x,hit.y))return;
      b.distanceLeft=Math.max(0,b.distanceLeft-remDist);
      curX = hit.x;
      curY = hit.y;
      b.traveled += remDist;
      b.totalTraveled += remDist;
      break;
    }

    b.x = curX;
    b.y = curY;
    if(b.distanceLeft<=1e-6)this.finishBullet(b);
  }

  private recordCircuitSegment(b: Bullet, x1: number, y1: number, x2: number, y2: number, segDist: number): void {
    const maxR = Math.max(1e-4, b.circuitMaxRange);
    const p0 = b.circuitTraveled / maxR;
    b.circuitTraveled += segDist;
    const p1 = b.circuitTraveled / maxR;
    this.circuit.addSegment(x1, y1, x2, y2, p0, p1, CIRCUIT.trailLife, b.sizeScale);
  }

  private finishBullet(b: Bullet): void {
    if(b.replay){this.revolver.finish(b.replay);b.replay=null;}
    this.bullets.release(b);
  }

  private recordSegment(b: Bullet, x: number, y: number, tx: number, ty: number): boolean {
    if(!b.replay)return true;
    if(this.revolver.record(b.replay,x,y)&&this.revolver.record(b.replay,tx,ty))return true;
    // Stop at the last recorded vertex rather than replaying an invented shortcut.
    b.x=b.replay.points[(b.replay.count-1)*2];b.y=b.replay.points[(b.replay.count-1)*2+1];
    this.finishBullet(b);return false;
  }

  private replaySegment(shot: ReverseShot, x: number, y: number, tx: number, ty: number): void {
    const length=Math.hypot(tx-x,ty-y);if(length<1e-8)return;
    const dx=(tx-x)/length;const dy=(ty-y)/length;const w=this.world;
    // Target identities prevent repeated damage when a replay remains inside a creature.
    for(let guard=0;this.targets&&guard<16&&shot.hits<REVERSE.maxHits;guard++){
      const t=this.targets.raycast(x,y,dx,dy,length,shot.targets);if(t<0)break;
      const key=this.targets.targetKey??this.targets;
      if(shot.targets.has(key))break;
      shot.targets.add(key);shot.hits++;
      this.targets.applyHit(shot.damage,x+dx*t,y+dy*t);
      this.napalm.igniteAt(x+dx*t,y+dy*t,4,shot.ownerId);
      this.events.onCreatureHit?.(x+dx*t,y+dy*t,-dx,-dy);
    }
    let remaining=length;let ox=x;let oy=y;
    for(let guard=0;guard<32&&remaining>1e-6&&shot.hits<REVERSE.maxHits;guard++){
      if(!gridRaycast(w.subSolidQuery,w.subCellSize,ox,oy,dx,dy,remaining,hit))break;
      if(!w.subInBounds(hit.cx,hit.cy))break;
      const cx=hit.cx>>1;const cy=hit.cy>>1;const index=cy*w.width+cx;const sub=w.health[index]===0;
      const key=sub?w.width*w.height+hit.cy*w.subWidth+hit.cx:index;
      if(!shot.cells.has(index)&&!shot.cells.has(key)){
        shot.cells.add(key);shot.hits++;
        let damage=shot.damage+w.breachBonusSub(hit.cx,hit.cy,shot.terrainDamageBonus)+(w.coreId[index]>0?shot.coreDamageBonus:0);
        if(sub?w.isBlightSubAt(hit.cx,hit.cy):w.isBlightAt(cx,cy))damage=Math.round(damage*shot.blightMultiplier);
        const result=w.damageSub(hit.cx,hit.cy,damage,true,dx,dy,shot.halfDamage);
        if(result>0)this.napalm.igniteAt(hit.x,hit.y,4,shot.ownerId);
        this.events.onImpact?.(hit.x,hit.y,hit.nx,hit.ny,cx,cy,result,sub,shot.ownerId);
      }
      const size=sub?w.subCellSize:w.cellSize;const gx=sub?hit.cx:cx;const gy=sub?hit.cy:cy;
      const ex=Math.abs(dx)>1e-9?(((dx>0?gx+1:gx)*size)-ox)/dx:Infinity;
      const ey=Math.abs(dy)>1e-9?(((dy>0?gy+1:gy)*size)-oy)/dy:Infinity;
      const advance=Math.min(remaining,Math.max(hit.t+1e-3,Math.min(ex,ey)+1e-3));
      ox+=dx*advance;oy+=dy*advance;remaining-=advance;
    }
  }

  /** Keep stationary katana slash anchored to the player and apply its melee hit once. */
  private updateStationarySlash(b: Bullet): void {
    if (b.ownerSoldier && b.ownerSoldier.alive) {
      b.x = (b.ownerWingman?.x ?? b.ownerSoldier.x) + b.dx * b.slashOffset;
      b.y = (b.ownerWingman?.y ?? b.ownerSoldier.y) + b.dy * b.slashOffset;
    }
    if (b.slashHitDone) return;
    b.slashHitDone = true;
    if (b.slashCircular) {
      this.applyCircularSlash(b);
    } else {
      this.applyMeleeSlash(b);
    }
  }

  /** Sweep a stationary directional katana slash right in front of the player. */
  private applyMeleeSlash(b: Bullet): void {
    const w = this.world;
    const cs = w.cellSize;
    const ss = w.subCellSize;
    const originX = b.ownerWingman?.x ?? b.ownerSoldier?.x ?? b.x - b.dx * b.slashOffset;
    const originY = b.ownerWingman?.y ?? b.ownerSoldier?.y ?? b.y - b.dy * b.slashOffset;
    const reach = (b.ownerSoldier?.radius ?? 3.2) * (b.ownerWingman ? 0.5 : 1) + BULLET.muzzleGap + b.slashRange;

    let curX = originX;
    let curY = originY;
    let remDist = reach;
    let pierceLeft = b.pierceLeft;
    let guard = 0;
    const hit = makeRayHit();

    while (remDist > 1e-4 && guard++ < 16) {
      const terrainHit = gridRaycast(w.subSolidQuery, ss, curX, curY, b.dx, b.dy, remDist, hit);

      if (this.targets) {
        const ct = this.targets.raycast(curX, curY, b.dx, b.dy, terrainHit ? hit.t : remDist);
        if (ct >= 0) {
          const ix = curX + b.dx * ct;
          const iy = curY + b.dy * ct;
          this.targets.applyHit(b.damage, ix, iy);
          this.napalm.igniteAt(ix, iy, 4, b.ownerId);
          this.events.onCreatureHit?.(ix, iy, -b.dx, -b.dy);
          if (pierceLeft <= 0) return;
          pierceLeft--;
          remDist -= ct + 1;
          curX = ix + b.dx;
          curY = iy + b.dy;
          continue;
        }
      }

      if (!terrainHit) break;

      const hcx = hit.cx >> 1;
      const hcy = hit.cy >> 1;
      const inside = w.inBounds(hcx, hcy);
      if (inside && w.boundary[hcy * w.width + hcx] !== 0) break;

      const cellIdx = hcy * w.width + hcx;
      const isSub = inside && w.health[cellIdx] === 0;
      const isCore = inside && !isSub && w.coreId[cellIdx] > 0;
      const isBlight = isSub ? w.isBlightSubAt(hit.cx, hit.cy) : w.isBlightAt(hcx, hcy);
      let hitDmg = b.damage + w.breachBonusSub(hit.cx, hit.cy, b.terrainDamageBonus) + (isCore ? this.stats.coreDamageBonus * (b.halfDamage ? 0.5 : 1) : 0);
      if (isBlight && b.blightMultiplier > 1) {
        hitDmg = b.halfDamage ? hitDmg * b.blightMultiplier : Math.round(hitDmg * b.blightMultiplier);
      }
      const beforeHp = isSub ? w.subHealth[hit.cy * w.subWidth + hit.cx] : inside ? w.health[cellIdx] : 0;
      this.currentOwnerId = b.ownerId;
      const result = w.damageSub(hit.cx, hit.cy, hitDmg, true, b.dx, b.dy, b.halfDamage);
      this.currentOwnerId = 0;
      if (result > 0) this.napalm.igniteAt(hit.x, hit.y, 4, b.ownerId);
      const afterHp = isSub ? w.subHealth[hit.cy * w.subWidth + hit.cx] : inside ? w.health[cellIdx] : 0;
      if (b.momentumBoosted) this.telemetry.katanaBoostedDamage += Math.max(0, beforeHp - afterHp);
      this.events.onImpact?.(hit.x, hit.y, hit.nx, hit.ny, hcx, hcy, result, isSub, b.ownerId);

      if (b.slashWidth > 0) {
        this.cleaveSlashSides(b, hit.cx, hit.cy, hit.nx, hit.ny);
      }

      if (result === 0 || pierceLeft <= 0) break;
      pierceLeft--;

      const S = isSub ? ss : cs;
      const targetX = isSub ? hit.cx : hcx;
      const targetY = isSub ? hit.cy : hcy;
      let distToExit = hit.t + S * 1.05;
      if (Math.abs(b.dx) > 1e-6) {
        const exitX = (b.dx > 0 ? targetX + 1 : targetX) * S;
        const tx = (exitX - curX) / b.dx;
        if (tx > hit.t) distToExit = Math.min(distToExit, tx + 0.5);
      }
      if (Math.abs(b.dy) > 1e-6) {
        const exitY = (b.dy > 0 ? targetY + 1 : targetY) * S;
        const ty = (exitY - curY) / b.dy;
        if (ty > hit.t) distToExit = Math.min(distToExit, ty + 0.5);
      }
      const stepPast = Math.max(0.5, distToExit);
      remDist -= stepPast;
      curX += b.dx * stepPast;
      curY += b.dy * stepPast;
      if (!w.inBounds(Math.floor(curX / cs), Math.floor(curY / cs))) break;
    }
  }

  /** Sweep a 360-degree circular katana swipe centered on the soldier. */
  private applyCircularSlash(b: Bullet): void {
    const w = this.world;
    const ss = w.subCellSize;
    const cx = b.x;
    const cy = b.y;
    const radius = (b.ownerSoldier?.radius ?? 3.2) + BULLET.muzzleGap + b.slashRange;
    const r2 = radius * radius;

    if (this.targets) {
      const hitTargets = new Set<object>();
      const rays = 16;
      for (let i = 0; i < rays; i++) {
        const ang = (i / rays) * Math.PI * 2;
        const rdx = Math.cos(ang);
        const rdy = Math.sin(ang);
        const ct = this.targets.raycast(cx, cy, rdx, rdy, radius, hitTargets);
        if (ct >= 0) {
          const ix = cx + rdx * ct;
          const iy = cy + rdy * ct;
          if (this.targets.targetKey) hitTargets.add(this.targets.targetKey);
          this.targets.applyHit(b.damage, ix, iy);
          this.napalm.igniteAt(ix, iy, 4, b.ownerId);
          this.events.onCreatureHit?.(ix, iy, -rdx, -rdy);
        }
      }
    }

    const sx0 = Math.max(0, Math.floor((cx - radius) / ss));
    const sx1 = Math.min(w.subWidth - 1, Math.floor((cx + radius) / ss));
    const sy0 = Math.max(0, Math.floor((cy - radius) / ss));
    const sy1 = Math.min(w.subHeight - 1, Math.floor((cy + radius) / ss));
    const hitNorm = new Set<number>();

    for (let sy = sy0; sy <= sy1; sy++) {
      const wy = (sy + 0.5) * ss;
      const dy = wy - cy;
      for (let sx = sx0; sx <= sx1; sx++) {
        const wx = (sx + 0.5) * ss;
        const dx = wx - cx;
        if (dx * dx + dy * dy > r2) continue;
        if (!w.subSolidAt(sx, sy)) continue;

        const hcx = sx >> 1;
        const hcy = sy >> 1;
        if (!w.inBounds(hcx, hcy)) continue;
        const cellIdx = hcy * w.width + hcx;
        if (w.boundary[cellIdx] !== 0) continue;

        const isSub = w.health[cellIdx] === 0;
        if (!isSub) {
          if (hitNorm.has(cellIdx)) continue;
          hitNorm.add(cellIdx);
        }

        const isCore = !isSub && w.coreId[cellIdx] > 0;
        const isBlight = isSub ? w.isBlightSubAt(sx, sy) : w.isBlightAt(hcx, hcy);
        let dmg = b.damage + w.breachBonusSub(sx, sy, b.terrainDamageBonus) + (isCore ? this.stats.coreDamageBonus * (b.halfDamage ? 0.5 : 1) : 0);
        if (isBlight && b.blightMultiplier > 1) {
          dmg = b.halfDamage ? dmg * b.blightMultiplier : Math.round(dmg * b.blightMultiplier);
        }
        const dist = Math.hypot(dx, dy) || 1;
        const dirX = dx / dist;
        const dirY = dy / dist;
        const beforeHp = isSub ? w.subHealth[sy * w.subWidth + sx] : w.health[cellIdx];
        this.currentOwnerId = b.ownerId;
        const res = w.damageSub(sx, sy, dmg, true, dirX, dirY, b.halfDamage);
        this.currentOwnerId = 0;
        if (res > 0) {
          const afterHp = isSub ? w.subHealth[sy * w.subWidth + sx] : w.health[cellIdx];
          if (b.momentumBoosted) this.telemetry.katanaBoostedDamage += Math.max(0, beforeHp - afterHp);
          this.napalm.igniteAt(wx, wy, ss, b.ownerId);
          this.events.onImpact?.(wx, wy, -dirX, -dirY, hcx, hcy, res, isSub, b.ownerId);
        }
      }
    }
  }

  /** Cleave adjacent cells across the katana slash arc width. */
  private cleaveSlashSides(
    b: Bullet,
    hitSubX: number,
    hitSubY: number,
    nx: number,
    ny: number,
  ): void {
    const w = this.world;
    const ss = w.subCellSize;
    // Perpendicular vector to projectile direction: (-dy, dx)
    const px = -b.dy;
    const py = b.dx;
    const maxSteps = Math.min(b.gale ? 12 : 4, Math.max(1, Math.floor(b.slashWidth / (ss * 2))));
    const centerNormIdx = (hitSubY >> 1) * w.width + (hitSubX >> 1);
    let cleavedNormIdx = -1;

    for (let step = 1; step <= maxSteps; step++) {
      for (const sign of [-1, 1]) {
        const sx = hitSubX + Math.round(px * step * sign);
        const sy = hitSubY + Math.round(py * step * sign);
        if (!w.subInBounds(sx, sy)) continue;
        if (!w.subSolidAt(sx, sy)) continue;

        const hcx = sx >> 1;
        const hcy = sy >> 1;
        const inside = w.inBounds(hcx, hcy);
        if (!inside) continue;
        const cellIdx = hcy * w.width + hcx;

        // If this is a normal solid cell, don't re-damage the center cell or a cell already cleaved this strike
        const isSub = w.health[cellIdx] === 0;
        if (!isSub) {
          if (cellIdx === centerNormIdx || cellIdx === cleavedNormIdx) continue;
          cleavedNormIdx = cellIdx;
        }

        if(b.gale){
          const key=isSub?w.width*w.height+sy*w.subWidth+sx:cellIdx;
          if(b.galeCells.has(key)||b.galeCells.size>=64)continue;
          b.galeCells.add(key);
        }
        const isCore = !isSub && w.coreId[cellIdx] > 0;
        const isBlight = isSub ? w.isBlightSubAt(sx, sy) : w.isBlightAt(hcx, hcy);

        let dmg = b.damage + w.breachBonusSub(sx, sy, b.terrainDamageBonus) + (isCore ? this.stats.coreDamageBonus * (b.halfDamage ? 0.5 : 1) : 0);
        if (isBlight && b.blightMultiplier > 1) {
          dmg = b.halfDamage ? dmg * b.blightMultiplier : Math.round(dmg * b.blightMultiplier);
        }
        const res = w.damageSub(sx, sy, dmg, true, b.dx, b.dy, b.halfDamage);
        if (res > 0) {
          const wx = (sx + 0.5) * ss;
          const wy = (sy + 0.5) * ss;
          this.napalm.igniteAt(wx, wy, ss, b.ownerId);
          this.events.onImpact?.(wx, wy, nx, ny, hcx, hcy, res, isSub, b.ownerId);
        }
      }
    }
  }

  /** Shared terrain damage/owner pipeline for rockets and independent goo mines. */
  private damageBlast(
    source: Pick<Bullet, "damage" | "terrainDamageBonus" | "blightMultiplier" | "ownerId">,
    ix: number, iy: number, nx: number, ny: number, radCells: number, halfDamage = false, rebound = false,
  ): void {
    const w = this.world;
    const cs = w.cellSize;
    const centerCx = Math.floor(ix / cs);
    const centerCy = Math.floor(iy / cs);
    const rCeil = Math.ceil(radCells);
    const r2 = radCells * radCells;

    for (let dy = -rCeil; dy <= rCeil; dy++) {
      const cy = centerCy + dy;
      if (cy < 0 || cy >= w.height) continue;
      for (let dx = -rCeil; dx <= rCeil; dx++) {
        const cx = centerCx + dx;
        if (cx < 0 || cx >= w.width) continue;
        const d2 = dx * dx + dy * dy;
        if (d2 > r2) continue;
        // Full damage near epicenter, tapering slightly at outer blast edge.
        const falloff = 1 - 0.35 * (Math.sqrt(d2) / Math.max(1, radCells));
        const idx = cy * w.width + cx;
        const wasSub = w.health[idx] === 0;
        const isCore = !wasSub && w.coreId[idx] > 0;
        const amount = (source.damage + w.breachBonus(cx, cy, source.terrainDamageBonus)) * falloff;
        const exact = halfDamage || rebound;
        let dmg = exact ? amount : Math.max(1, Math.round(amount));
        if (isCore && !rebound) dmg += this.stats.coreDamageBonus * (halfDamage ? 0.5 : 1);
        if (source.blightMultiplier > 1 && w.isBlightAt(cx, cy)) {
          dmg *= source.blightMultiplier;
          if (!exact) dmg = Math.round(dmg);
        }
        const res = w.damage(cx, cy, dmg, true, (cx + 0.5) * cs - ix, (cy + 0.5) * cs - iy, exact);
        if (res > 0) {
          const wx = (cx + 0.5) * cs;
          const wy = (cy + 0.5) * cs;
          this.events.onImpact?.(wx, wy, nx, ny, cx, cy, res, wasSub, source.ownerId);
        }
      }
    }

  }

  private detonateRocket(
    b: Bullet,
    ix: number,
    iy: number,
    nx: number,
    ny: number,
    centerCx: number,
    centerCy: number,
  ): void {
    const cs = this.world.cellSize;
    const radCells = b.explosionRadius;

    if (b.freezeRocket) {
      const allTargets: (Creature | Encounter)[] = [];
      if (this.creatures) {
        allTargets.push(...this.creatures.flowers, ...this.creatures.worms, ...this.creatures.specimens);
      }
      if (this.late) {
        for (const a of this.late.actors) if (a.alive && a.kind !== "grove") allTargets.push(a);
      }
      this.freeze.freezeArea(ix, iy, radCells * cs * this.stats.freezeRocketRadiusMult, b.ownerId, allTargets, this.stats.freezeRocketDuration);
      this.events.onExplosion?.(ix, iy, radCells * cs, 0);
      return;
    }

    if (b.burrowerGroupId > 0) {
      const charges = this.burrower.detonateGroup(
        b.burrowerGroupId,
        ix,
        iy,
        b.damage,
        radCells,
        b.ownerId,
        b.terrainDamageBonus,
        b.blightMultiplier,
      );
      this.currentOwnerId = b.ownerId;
      for (const ch of charges) {
        const chCx = Math.floor(ch.x / cs);
        const chCy = Math.floor(ch.y / cs);
        this.damageBlast(ch, (chCx + 0.5) * cs, (chCy + 0.5) * cs, nx, ny, ch.radiusCells, b.halfDamage);
        this.napalm.igniteAt(ch.x, ch.y, ch.radiusCells * cs, ch.ownerId);
        this.events.onExplosion?.(ch.x, ch.y, ch.radiusCells * cs, ch.damage);
      }
      this.currentOwnerId = 0;
      return;
    }

    this.currentOwnerId = b.ownerId;
    this.damageBlast(b, (centerCx + 0.5) * cs, (centerCy + 0.5) * cs, nx, ny, radCells, b.halfDamage);
    this.currentOwnerId = 0;
    this.napalm.igniteAt(ix, iy, radCells * cs, b.ownerId);

    this.events.onExplosion?.(ix, iy, radCells * cs, b.damage);

    // Spawn secondary cluster mini-bombs if upgraded.
    if (b.clusterCount > 0) {
      const baseAng = Math.atan2(ny || -b.dy, nx || -b.dx);
      for (let i = 0; i < b.clusterCount; i++) {
        const a = baseAng + this.rng.range(-1.2, 1.2);
        const spd = this.rng.range(110, 195);
        this.spawnBullet(
          ix + (nx || 0) * 2,
          iy + (ny || 0) * 2,
          Math.cos(a),
          Math.sin(a),
          spd,
          Math.max(1, Math.ceil(b.damage * (b.halfDamage ? 1 : 0.5))),
          this.rng.range(0.18, 0.32),
          0,
          b.ownerId,
          0,
          Math.max(1.4, radCells / b.sizeScale * 0.55),
          0,
          1,
          b.sizeScale,
          b.halfDamage ? 0.5 : 1,
        );
      }
    }
  }

  /** Throw an equippable secondary sticky grenade from a soldier. */
  throwGrenade(
    s: Soldier,
    blastRadius: number,
    damage: number,
    shrapnelCount: number,
    blightMult: number,
    overrideDx?: number,
    overrideDy?: number,
  ): StickyGrenade | null {
    let dx = 0;
    let dy = 0;
    if (overrideDx !== undefined && overrideDy !== undefined) {
      const len = Math.hypot(overrideDx, overrideDy);
      if (len > 1e-6) {
        dx = overrideDx / len;
        dy = overrideDy / len;
      }
    }
    if (dx === 0 && dy === 0) {
      const vlen = Math.hypot(s.vx, s.vy);
      if (vlen > 1e-6) {
        dx = s.vx / vlen;
        dy = s.vy / vlen;
      } else if (Number.isFinite(s.facingAngle)) {
        dx = Math.cos(s.facingAngle);
        dy = Math.sin(s.facingAngle);
      } else {
        dx = 0;
        dy = 1;
      }
    }

    const g = this.grenades.acquire();
    if (!g) return null;
    g.x = s.x + dx * 6;
    g.y = s.y + dy * 6;
    g.dx = dx;
    g.dy = dy;
    g.speed = GRENADE.throwSpeed;
    g.stuck = false;
    g.stuckCx = 0;
    g.stuckCy = 0;
    g.stuckNx = 0;
    g.stuckNy = 0;
    g.fuse = GRENADE.fuseSeconds;
    g.maxFuse = GRENADE.fuseSeconds;
    g.sizeScale = s.projectileScale;
    g.halfDamage = s.damageScale < 1;
    g.radiusCells = blastRadius * g.sizeScale;
    g.terrainDamageBonus = s.mods.terrainDamageBonus * s.damageScale;
    g.damage = (damage + this.stats.globalDamageBonus + s.mods.damageBonus) * s.damageScale;
    g.shrapnelCount = shrapnelCount;
    g.blightMultiplier = blightMult;
    g.ownerId = s.id;
    g.age = 0;
    g.beepTimer = 0.25;
    g.rotation = Math.atan2(dy, dx);
    this.events.onGrenadeThrow?.(s, g.x, g.y, dx, dy);
    return g;
  }

  /** Update all active flying and stuck grenades. */
  updateGrenades(dt: number): void {
    const items = this.grenades.items;
    const w = this.world;
    const cs = w.cellSize;
    const ss = w.subCellSize;

    for (let i = 0; i < items.length; i++) {
      const g = items[i];
      if (!g.active) continue;

      g.age += dt;

      if (!g.stuck) {
        g.rotation += 10 * dt;
        const dist = g.speed * dt;
        if (gridRaycast(w.subSolidQuery, ss, g.x, g.y, g.dx, g.dy, dist, hit)) {
          g.stuck = true;
          g.x = hit.x;
          g.y = hit.y;
          g.stuckNx = hit.nx;
          g.stuckNy = hit.ny;
          g.stuckCx = hit.cx >> 1;
          g.stuckCy = hit.cy >> 1;
          g.fuse = g.maxFuse;
          g.beepTimer = 0.2;
          this.events.onGrenadeStick?.(g.x, g.y, g.stuckNx, g.stuckNy);
        } else {
          g.x += g.dx * dist;
          g.y += g.dy * dist;
          if (g.age > 2.5 || !w.inBounds(Math.floor(g.x / cs), Math.floor(g.y / cs))) {
            this.detonateGrenade(g);
          }
        }
      } else {
        g.fuse -= dt;
        g.beepTimer -= dt;
        if (g.beepTimer <= 0) {
          g.beepTimer = Math.max(0.08, g.fuse * 0.35);
          this.events.onGrenadeBeep?.(g.x, g.y, Math.max(0, g.fuse / g.maxFuse));
        }

        const inside = w.inBounds(g.stuckCx, g.stuckCy);
        const cellIdx = g.stuckCy * w.width + g.stuckCx;
        if (inside && w.health[cellIdx] === 0 && w.subHealth[cellIdx] === 0) {
          this.detonateGrenade(g);
        } else if (g.fuse <= 0) {
          this.detonateGrenade(g);
        }
      }
    }
  }

  /** Detonate a sticky grenade, creating explosive damage and secondary shrapnel. */
  detonateGrenade(g: StickyGrenade): void {
    const w = this.world;
    const cs = w.cellSize;
    const centerCx = Math.floor(g.x / cs);
    const centerCy = Math.floor(g.y / cs);
    const radCells = g.radiusCells;
    const rCeil = Math.ceil(radCells);
    const r2 = radCells * radCells;

    for (let dy = -rCeil; dy <= rCeil; dy++) {
      const cy = centerCy + dy;
      if (cy < 0 || cy >= w.height) continue;
      for (let dx = -rCeil; dx <= rCeil; dx++) {
        const cx = centerCx + dx;
        if (cx < 0 || cx >= w.width) continue;
        const d2 = dx * dx + dy * dy;
        if (d2 > r2) continue;

        const falloff = 1 - 0.3 * (Math.sqrt(d2) / Math.max(1, radCells));
        const idx = cy * w.width + cx;
        const wasSub = w.health[idx] === 0;
        const isCore = !wasSub && w.coreId[idx] > 0;
        const isBlight = wasSub ? w.isBlightSubAt(cx * 2, cy * 2) : w.isBlightAt(cx, cy);

        const amount = (g.damage + w.breachBonus(cx, cy, g.terrainDamageBonus)) * falloff;
        let dmg = g.halfDamage ? amount : Math.max(1, Math.round(amount));
        if (isCore) dmg += this.stats.coreDamageBonus * (g.halfDamage ? 0.5 : 1);
        if (isBlight && g.blightMultiplier > 1) {
          dmg = g.halfDamage ? dmg * g.blightMultiplier : Math.round(dmg * g.blightMultiplier);
        }

        const res = w.damage(cx, cy, dmg, true, (cx + 0.5) * cs - g.x, (cy + 0.5) * cs - g.y, g.halfDamage);
        if (res > 0) {
          const wx = (cx + 0.5) * cs;
          const wy = (cy + 0.5) * cs;
          this.events.onImpact?.(wx, wy, g.stuckNx || 0, g.stuckNy || -1, cx, cy, res, wasSub, g.ownerId);
        }
      }
    }

    this.napalm.igniteAt(g.x, g.y, radCells * cs, g.ownerId);
    this.events.onExplosion?.(g.x, g.y, radCells * cs, g.damage);

    // Expel shrapnel fragments if upgraded
    if (g.shrapnelCount > 0) {
      const baseAng = Math.atan2(g.stuckNy || -g.dy, g.stuckNx || -g.dx);
      for (let i = 0; i < g.shrapnelCount; i++) {
        const a = baseAng + this.rng.range(-1.4, 1.4);
        const spd = this.rng.range(130, 220);
        this.spawnBullet(
          g.x + (g.stuckNx || 0) * 2,
          g.y + (g.stuckNy || 0) * 2,
          Math.cos(a),
          Math.sin(a),
          spd,
          Math.max(1, Math.ceil(g.damage * (g.halfDamage ? 0.8 : 0.4))),
          this.rng.range(0.25, 0.45),
          0,
          g.ownerId,
          0,
          0,
          0,
          0,
          g.sizeScale,
          g.halfDamage ? 0.5 : 1,
        );
      }
    }

    this.grenades.release(g);
  }

  /** Update active autoturrets: track target block, swivel toward target, fire. */
  updateTurrets(dt: number): void {
    this.turrets.update(dt, this.world, this);
  }

  /** Deploy temporary autoturrets around a soldier. */
  deployTurrets(
    s: Soldier,
    count: number,
    damage: number,
    fireRate: number,
    turnSpeed: number,
  ): AutoTurret[] {
    const deployed: AutoTurret[] = [];
    const cs = this.world.cellSize;
    const facing = s.facingAngle ?? (Math.atan2(s.vy, s.vx) || 0);

    for (let i = 0; i < count; i++) {
      let offsetAngle = 0;
      const dist = 14;
      if (count === 1) {
        offsetAngle = facing + Math.PI;
      } else if (count === 2) {
        // Left and right flanks
        offsetAngle = facing + (i === 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
      } else {
        // Uniform circular distribution
        offsetAngle = facing + (i / count) * Math.PI * 2;
      }

      let tx = s.x + Math.cos(offsetAngle) * dist;
      let ty = s.y + Math.sin(offsetAngle) * dist;

      // Avoid spawning inside solid wall
      const cx = Math.floor(tx / cs);
      const cy = Math.floor(ty / cs);
      if (
        cx >= 0 &&
        cx < this.world.width &&
        cy >= 0 &&
        cy < this.world.height &&
        this.world.health[cy * this.world.width + cx] > 0
      ) {
        tx = s.x + Math.cos(offsetAngle) * 4;
        ty = s.y + Math.sin(offsetAngle) * 4;
      }

      const turret = this.turrets.spawn(
        tx,
        ty,
        offsetAngle,
        TURRET.lifetime,
        damage,
        fireRate * s.fireRateScale,
        turnSpeed,
        s.id,
      );
      if (turret) {
        turret.sizeScale = s.projectileScale;
        turret.damageScale = s.damageScale;
        deployed.push(turret);
      }
    }
    return deployed;
  }

  /** Narrow actor-shot interface: no fake Soldier and no inherited ricochet policy. */
  fireDroneShot(shot: DroneShot): void {
    const bullet = this.spawnBullet(shot.x, shot.y, shot.dx, shot.dy, DRONE.bulletSpeed,
      shot.damage, 1.1, 0, shot.ownerId, shot.pierce, 0, 0, 0, shot.sizeScale, shot.damageScale);
    if (!bullet) return;
    bullet.terrainDamageBonus = shot.terrainDamageBonus;
    bullet.blightMultiplier = shot.blightMultiplier;
    bullet.fromDrone = true;
    this.events.onDroneShot?.(shot.x, shot.y);
  }

  /** Fires a bullet from an autoturret barrel at the tracked block. */
  fireTurretShot(
    ownerId: number,
    x: number,
    y: number,
    dx: number,
    dy: number,
    damage: number,
    sizeScale = 1,
    damageScale = 1,
  ): void {
    this.spawnBullet(
      x,
      y,
      dx,
      dy,
      TURRET.bulletSpeed,
      damage,
      1.2,
      0,
      ownerId,
      0,
      0,
      0,
      0,
      sizeScale,
      damageScale,
    );
    this.events.onShot?.({ id: ownerId, x, y, ejectSide: 1 } as unknown as Soldier, dx, dy, x, y);
  }
}
