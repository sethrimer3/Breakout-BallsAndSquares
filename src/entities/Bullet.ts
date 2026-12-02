import type { ReverseShot } from "../systems/ReverseRevolver";
import type { Soldier, Wingman } from "./Soldier";

export class Bullet {
  homing = false;
  homingCooldown = 0;
  homingLocked = false;
  homingX = 0;
  homingY = 0;
  active = false;
  replay: ReverseShot | null = null;
  gale = false;
  readonly galeCells = new Set<number>();
  distanceLeft = Infinity;
  afterimage = false;
  fromDrone = false;
  bounces = 0;
  momentumBoosted = false;
  x = 0;
  y = 0;
  /** Normalized direction. */
  dx = 0;
  dy = 0;
  speed = 0;
  sizeScale = 1;
  halfDamage = false;
  terrainDamageBonus = 0;
  damage = 1;
  life = 0;
  /** Number of additional solid blocks this projectile can penetrate before expiring. */
  pierceLeft = 0;
  /** Ordinary ammunition only; piercing shots never receive a bounce budget. */
  bounceLeft = 0;
  bounceRetention = 1;
  /** Explosion radius in cells (> 0 for rockets / cluster bombs). */
  explosionRadius = 0;
  /** Number of secondary cluster mini-bombs spawned upon detonation. */
  clusterCount = 0;
  /** Visual style: 0 = standard round, 1 = rocket, 2 = sniper hyper-velocity tracer, 3 = katana slash, 4 = flame jet. */
  style: 0 | 1 | 2 | 3 | 4 = 0;
  /** Damage multiplier against blight blocks (blight cores, pink sub-blight, grown blight). */
  blightMultiplier = 1;
  /** Slash arc width in world units (for katana slashes). */
  slashWidth = 0;
  /** Arc tilt/curvature angle (for katana slashes). */
  slashAngle = 0;
  /** Forward reach in world units for stationary melee slashes / circular swipe radius. */
  slashRange = 0;
  /** Forward offset from owner soldier center so the stationary slash sits right in front of the player. */
  slashOffset = 0;
  /** Whether a stationary melee slash has already applied its hit sweep. */
  slashHitDone = false;
  /** True for a 360-degree circular katana swipe triggered on wall bounce. */
  slashCircular = false;
  /** Owner soldier reference used to keep stationary slashes anchored in front of the player. */
  ownerSoldier: Soldier | null = null;
  ownerWingman: Wingman | null = null;
  /** Initial max lifetime for alpha/animation scaling. */
  maxLife = 0;
  /** Distance since launch or last reflection, used to clamp the straight tracer. */
  traveled = 0;
  /** Actual flight distance across all reflected segments. */
  totalTraveled = 0;
  /**
   * Distance still to "advance" from the soldier's center to the muzzle on the
   * first cast. The first cast starts at the soldier center (always clear) so a
   * wall between the center and muzzle is always detected.
   */
  pendingAdvance = 0;
  ownerId = 0;
  /** Burrower rocket state. */
  burrowerGroupId = 0;
  burrowerDrilling = false;
  burrowerDrillDist = 0;
  burrowerDrilledCells = 0;
  burrowerMinesPlaced = 0;
  burrowerLastMineDist = -999;
  /** Freeze Rocket flag (cold-only burst, no terrain damage). */
  freezeRocket = false;
  /** Vacuum Pulse pellet flag (for rendering). */
  vacuumPellet = false;
  /** Napalm Garden spray flag (places unlit fuel, no fire ignition). */
  napalmSpray = false;
  /** Cryospray mist flag (cold-only, no fire ignition). */
  cryoSpray = false;
  /** A shuriken shard (drawn as a steel sliver). */
  shard = false;
  /** Overcharge Conductor charging round (zero direct damage, stacks per target). */
  overcharge = false;
  /** Snapshot AR discharge power (arDamage + globalDamageBonus + soldier damageBonus) for Overcharge rounds. */
  overchargePower = 1;
  /** Snapshot soldier terrain damage bonus for Overcharge discharge terrain hits. */
  overchargeTerrainBonus = 0;
  /** Distinct terrain cell/subcell keys already charged by this projectile (max 1 stack per target per round). */
  overchargeHitCells = new Set<number>();
  /** Circuit Runner laser shot flag (centers on blocks and turns 90°). */
  circuit = false;
  /** Maximum cumulative travel range for this Circuit Runner shot. */
  circuitMaxRange = 0;
  /** Cumulative distance traveled by this Circuit Runner shot (including centering). */
  circuitTraveled = 0;
  /** Distinct terrain cell/subcell keys already struck by this Circuit Runner shot. */
  circuitHitKeys = new Set<number>();
  /** Distinct enemy/creature targets already struck by this Circuit Runner shot. */
  circuitHitTargets = new Set<object>();
  /** Previous head position for recording continuous right-angled trail segments. */
  circuitPrevX = 0;
  circuitPrevY = 0;
  /** Persistent Circuit Runner routing phase across frames. */
  circuitPhase: "flight" | "center1" | "center2" | "exit" = "flight";
  /** Elbow coordinate (end of first axis-aligned connector leg). */
  circuitMidX = 0;
  circuitMidY = 0;
  /** Target block/subcell center coordinate. */
  circuitCenterX = 0;
  circuitCenterY = 0;
  /** Pre-chosen non-reversing cardinal outgoing direction for the current impact. */
  circuitOutDx = 0;
  circuitOutDy = 0;
  /** Remaining exit clearance distance inside the centered cell/subcell. */
  circuitExitLeft = 0;
}

/** Reset all per-projectile fields on pooled Bullet reuse so no mutation state leaks. */
export function resetBulletFields(b: Bullet): void {
  b.homing = false;
  b.shard = false;
  b.homingCooldown = 0;
  b.homingLocked = false;
  b.homingX = b.homingY = 0;
  b.replay = null;
  b.gale = false;
  b.galeCells.clear();
  b.distanceLeft = Infinity;
  b.afterimage = false;
  b.fromDrone = false;
  b.bounces = 0;
  b.momentumBoosted = false;
  b.x = 0;
  b.y = 0;
  b.dx = 0;
  b.dy = 0;
  b.speed = 0;
  b.sizeScale = 1;
  b.halfDamage = false;
  b.terrainDamageBonus = 0;
  b.damage = 1;
  b.life = 0;
  b.pierceLeft = 0;
  b.bounceLeft = 0;
  b.bounceRetention = 1;
  b.explosionRadius = 0;
  b.clusterCount = 0;
  b.style = 0;
  b.blightMultiplier = 1;
  b.slashWidth = 0;
  b.slashAngle = 0;
  b.slashRange = 0;
  b.slashOffset = 0;
  b.slashHitDone = false;
  b.slashCircular = false;
  b.ownerSoldier = null;
  b.ownerWingman = null;
  b.maxLife = 0;
  b.traveled = 0;
  b.totalTraveled = 0;
  b.pendingAdvance = 0;
  b.ownerId = 0;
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
  b.overcharge = false;
  b.overchargePower = 1;
  b.overchargeTerrainBonus = 0;
  b.overchargeHitCells.clear();
  b.circuit = false;
  b.circuitMaxRange = 0;
  b.circuitTraveled = 0;
  b.circuitHitKeys.clear();
  b.circuitHitTargets.clear();
  b.circuitPrevX = 0;
  b.circuitPrevY = 0;
  b.circuitPhase = "flight";
  b.circuitMidX = 0;
  b.circuitMidY = 0;
  b.circuitCenterX = 0;
  b.circuitCenterY = 0;
  b.circuitOutDx = 0;
  b.circuitOutDy = 0;
  b.circuitExitLeft = 0;
}

/** Fixed-size object pool for bullets. */
export class BulletPool {
  readonly items: Bullet[];
  activeCount = 0;
  /** No free slot precedes this cursor when callers use release/clear. */
  private firstFree = 0;
  private readonly slots = new WeakMap<Bullet, number>();

  constructor(size: number) {
    this.items = new Array(size);
    for (let i = 0; i < size; i++) {
      this.items[i] = new Bullet();
      this.slots.set(this.items[i], i);
    }
  }

  acquire(): Bullet | null {
    const items = this.items;
    for (let i = this.firstFree; i < items.length; i++) {
      if (!items[i].active) {
        items[i].active = true;
        this.activeCount++;
        this.firstFree = i + 1;
        return items[i];
      }
    }
    return null;
  }

  release(b: Bullet): void {
    if (b.active) {
      b.active = false;
      this.activeCount--;
      const slot = this.slots.get(b);
      if (slot !== undefined && slot < this.firstFree) this.firstFree = slot;
    }
  }

  clear(): void {
    for (const b of this.items) b.active = false;
    this.activeCount = 0;
    this.firstFree = 0;
  }
}
