import { unlockTabs, findAllSpecials, openBlackMarkets } from "./helpers/progression";
import { describe, expect, it } from "vitest";
import { FRACTAL_STAR, SHURIKEN, shurikenDamageFor } from "../src/config";
import { Rng } from "../src/core/Rng";
import { Soldier, resolvePrimaryMutation, type SoldierStats } from "../src/entities/Soldier";
import { marketFor } from "../src/progression/BlackMarket";
import { SaveManager, type StorageLike } from "../src/progression/SaveManager";
import { UpgradeManager } from "../src/progression/UpgradeManager";
import { CombatSystem, type BulletTargets } from "../src/systems/CombatSystem";
import { insideStar, shurikenRadius } from "../src/rendering/ShurikenRenderer";
import { PixelWorld } from "../src/world/PixelWorld";

class MemStorage implements StorageLike {
  map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
}

function world(): PixelWorld {
  return new PixelWorld({ width: 40, height: 40, cellSize: 8, roomSize: 6 });
}

function baseStats(): SoldierStats {
  const st = new UpgradeManager(new SaveManager(new MemStorage())).getSoldierStats();
  st.shurikenUnlocked = true;
  return st;
}

/** A round enemy that moves when told to and soaks hits. */
class Dummy implements BulletTargets {
  body = { x: 0, y: 0, hp: 1000, alive: true };
  hits: number[] = [];
  private found = false;
  constructor(x: number, y: number, private r = 4) {
    this.body.x = x;
    this.body.y = y;
  }
  get targetKey(): object | null {
    return this.found ? this.body : null;
  }
  raycast(ox: number, oy: number, dx: number, dy: number, maxDist: number): number {
    this.found = false;
    if (!this.body.alive) return -1;
    const fx = ox - this.body.x;
    const fy = oy - this.body.y;
    const b = fx * dx + fy * dy;
    const c = fx * fx + fy * fy - this.r * this.r;
    const disc = b * b - c;
    if (disc < 0) return -1;
    const t = c <= 0 ? 0 : -b - Math.sqrt(disc);
    if (t < 0 || t > maxDist) return -1;
    this.found = true;
    return t;
  }
  applyHit(damage: number): boolean {
    if (!this.found) return false;
    this.found = false;
    this.hits.push(damage);
    this.body.hp -= damage;
    if (this.body.hp <= 0) this.body.alive = false;
    return true;
  }
}

function run(combat: CombatSystem, seconds: number, each?: () => void): void {
  for (let t = 0; t < seconds; t += 1 / 60) {
    each?.();
    combat.updateBullets(1 / 60);
  }
}

describe("Shuriken weapon", () => {
  it("gates its tree behind the unlock; Points climbs from a triangle to eight, raising damage", () => {
    const save = new SaveManager(new MemStorage());
    unlockTabs(save);
    const upg = new UpgradeManager(save);
    findAllSpecials(save.data);
    save.data.bank = 1e9;
    save.data.crystals = 1e9;
    save.data.lifetimePixels = 500;

    expect(upg.getSoldierStats().shurikenPoints).toBe(3);
    expect(upg.isUnlocked("shuriken_points")).toBe(false);
    expect(upg.buy("shuriken_unlock")).toBe(true);
    let last = upg.getSoldierStats().shurikenDamage;
    for (let points = 4; points <= 8; points++) {
      expect(upg.buy("shuriken_points")).toBe(true);
      const st = upg.getSoldierStats();
      expect(st.shurikenPoints).toBe(points);
      expect(st.shurikenDamage).toBeGreaterThan(last);
      last = st.shurikenDamage;
    }
    expect(upg.buy("shuriken_points")).toBe(false);
    expect(last).toBe(shurikenDamageFor(8));
    expect(upg.buy("shuriken_fire_rate")).toBe(true);
    expect(upg.buy("shuriken_shards")).toBe(true);
    expect(upg.buy("shuriken_fuse")).toBe(true);
    const st = upg.getSoldierStats();
    expect(st.shurikenFireRate).toBeCloseTo(SHURIKEN.fireRate * 1.12, 5);
    expect(st.shurikenShardRatio).toBeCloseTo(SHURIKEN.shardRatio + 0.1, 5);
    expect(st.shurikenFuse).toBeCloseTo(SHURIKEN.fuse - 0.08, 5);
  });

  it("keeps a shuriken loadout only while unlocked", () => {
    const store = new MemStorage();
    const s1 = new SaveManager(store);
    s1.data.upgrades.shuriken_unlock = 1;
    s1.data.loadouts[0].weapon = "shuriken";
    s1.save();
    expect(new SaveManager(store).data.loadouts[0].weapon).toBe("shuriken");
    s1.data.upgrades.shuriken_unlock = 0;
    s1.save();
    expect(new SaveManager(store).data.loadouts[0].weapon).toBe("pistol");
  });

  it("sticks into a block, deals impact damage, then shatters into one shard per point", () => {
    const w = world();
    const stats = baseStats();
    stats.shurikenPoints = 5;
    stats.shurikenDamage = shurikenDamageFor(5);
    const combat = new CombatSystem(w, new Rng(4), stats);
    const ci = 20 * w.width + 25;
    w.setCell(25, 20, 100000, "set", true);
    const s = new Soldier(100, 20 * 8 + 4, 1, 0, stats.speed, "shuriken");
    combat.fire(s, 1, 0);
    const star = combat.shuriken.items.find((x) => x.active)!;
    expect(star.points).toBe(5);
    run(combat, 0.6);
    expect(star.stuck).toBe(true);
    expect(star.host).toBe("terrain");
    const afterImpact = w.health[ci];
    expect(afterImpact).toBeLessThan(100000);
    // The star waits out its fuse in place, then breaks into 5 shards.
    const shattered = combat.shuriken.totalShattered;
    run(combat, SHURIKEN.fuse + 0.02);
    expect(combat.shuriken.totalShattered).toBe(shattered + 1);
    expect(star.active).toBe(false);
    const shards = combat.bullets.items.filter((b) => b.active && b.shard);
    expect(shards.length).toBeLessThanOrEqual(5);
    run(combat, SHURIKEN.shardLife + 0.05);
    // Shards flying back into the block deal secondary damage.
    expect(w.health[ci]).toBeLessThan(afterImpact);
  });

  it("rides along with a moving enemy and shatters into it", () => {
    const w = world();
    const stats = baseStats();
    const combat = new CombatSystem(w, new Rng(2), stats);
    const dummy = new Dummy(140, 100);
    combat.targets = dummy;
    const s = new Soldier(100, 100, 1, 0, stats.speed, "shuriken");
    combat.fire(s, 1, 0);
    const star = combat.shuriken.items.find((x) => x.active)!;
    run(combat, 0.3);
    expect(star.stuck).toBe(true);
    expect(star.host).toBe("target");
    expect(dummy.hits[0]).toBe(stats.shurikenDamage);
    const offX = star.x - dummy.body.x;
    const offY = star.y - dummy.body.y;
    // The enemy walks away; the star stays lodged where it hit.
    run(combat, 0.2, () => {
      dummy.body.x += 1;
      dummy.body.y -= 0.5;
    });
    expect(star.x - dummy.body.x).toBeCloseTo(offX, 5);
    expect(star.y - dummy.body.y).toBeCloseTo(offY, 5);
    run(combat, SHURIKEN.fuse + SHURIKEN.shardLife);
    expect(star.active).toBe(false);
    // Impact plus at least one shard.
    expect(dummy.hits.length).toBeGreaterThan(1);
  });

  it("shatters at once when its host dies", () => {
    const w = world();
    const stats = baseStats();
    const combat = new CombatSystem(w, new Rng(2), stats);
    const dummy = new Dummy(140, 100);
    combat.targets = dummy;
    combat.fire(new Soldier(100, 100, 1, 0, stats.speed, "shuriken"), 1, 0);
    run(combat, 0.3);
    const star = combat.shuriken.items.find((x) => x.active)!;
    expect(star.stuck).toBe(true);
    dummy.body.alive = false;
    run(combat, 1 / 60);
    expect(star.active).toBe(false);
  });

  it("rasterizes a distinct star for every point count", () => {
    for (let n = 3; n <= 8; n++) {
      const r = shurikenRadius(n, false);
      // Each tip is solid and the valley halfway between two tips is not, at the same radius.
      let tips = 0;
      for (let k = 0; k < n; k++) {
        const a = (k * Math.PI * 2) / n;
        if (insideStar(Math.cos(a) * r * 0.9, Math.sin(a) * r * 0.9, n, r, 0)) tips++;
        const v = a + Math.PI / n;
        expect(insideStar(Math.cos(v) * r * 0.9, Math.sin(v) * r * 0.9, n, r, 0)).toBe(false);
      }
      expect(tips).toBe(n);
    }
  });
});

describe("Shuriken Black Market paths", () => {
  it("offers two Exotic Matter paths with their own research", () => {
    const market = marketFor("shuriken")!;
    expect(market.unlock).toBe("shuriken_unlock");
    expect(market.paths.map((p) => p.mutation)).toEqual(["fractal_star", "razor_bloom"]);
    expect(market.paths[0].nodes).toEqual(["fractal_unlock", "fractal_edge", "fractal_split"]);
    expect(market.paths[1].nodes).toEqual(["razor_unlock", "razor_serrate", "razor_linger"]);

    const save = new SaveManager(new MemStorage());
    unlockTabs(save);
    findAllSpecials(save.data);
    openBlackMarkets(save);
    save.data.bank = 1e9;
    save.data.essence = 1e6;
    save.data.exoticMatter = 5;
    save.data.lifetimePixels = 500;
    const upg = new UpgradeManager(save);
    expect(upg.buy("shuriken_unlock")).toBe(true);
    expect(upg.pricesOf("fractal_unlock")[0].currency).toBe("exoticMatter");
    expect(upg.buy("fractal_unlock")).toBe(true);
    expect(upg.buy("fractal_split")).toBe(true);
    const st = upg.getSoldierStats();
    expect(st.fractalUnlocked).toBe(true);
    expect(st.fractalShards).toBe(FRACTAL_STAR.shards + 1);
    expect(resolvePrimaryMutation("shuriken", "fractal_star", st)).toBe("fractal_star");
    expect(resolvePrimaryMutation("shuriken", "razor_bloom", st)).toBe(null);
  });

  it("Fractal Star: shards are mini stars that stick and burst again", () => {
    const w = world();
    const stats = baseStats();
    stats.fractalUnlocked = true;
    const combat = new CombatSystem(w, new Rng(7), stats);
    // A box of solid blocks all around a pocket, so every mini star finds a wall.
    for (let x = 18; x <= 32; x++) for (let y = 14; y <= 26; y++) {
      if (x === 18 || x === 32 || y === 14 || y === 26) w.setCell(x, y, 100000, "set", true);
    }
    const s = new Soldier(25 * 8, 20 * 8, 1, 0, stats.speed, "shuriken", "free", 0, null, "fractal_star");
    combat.fire(s, 1, 0);
    run(combat, 0.4);
    const star = combat.shuriken.items.find((x) => x.active && !x.mini)!;
    expect(star.stuck).toBe(true);
    run(combat, SHURIKEN.fuse + 0.05);
    const minis = combat.shuriken.items.filter((x) => x.active && x.mini);
    expect(minis.length).toBe(stats.shurikenPoints);
    run(combat, FRACTAL_STAR.lifetime + 0.05);
    expect(minis.some((m) => m.stuck || !m.active)).toBe(true);
    run(combat, FRACTAL_STAR.fuse + 0.3);
    expect(combat.shuriken.activeCount).toBe(0);
    // 1 star + 3 minis all shattered.
    expect(combat.shuriken.totalShattered).toBe(1 + stats.shurikenPoints);
  });

  it("Razor Bloom: a stuck star grinds its host before shattering", () => {
    const w = world();
    const stats = baseStats();
    stats.razorUnlocked = true;
    const combat = new CombatSystem(w, new Rng(3), stats);
    const dummy = new Dummy(140, 100);
    combat.targets = dummy;
    const s = new Soldier(100, 100, 1, 0, stats.speed, "shuriken", "free", 0, null, "razor_bloom");
    combat.fire(s, 1, 0);
    run(combat, 0.3);
    const star = combat.shuriken.items.find((x) => x.active)!;
    expect(star.kind).toBe("razor");
    expect(star.stuck).toBe(true);
    const before = dummy.hits.length;
    run(combat, 0.5, () => {
      dummy.body.x += 0.5;
    });
    // Grind ticks land on the moving host while it is still lodged.
    expect(dummy.hits.length).toBeGreaterThan(before + 1);
    expect(star.active).toBe(true);
    run(combat, stats.razorGrindTime);
    expect(star.active).toBe(false);
  });
});
