import { hash2 } from "../core/math";
import type { Soldier, WeaponType } from "../entities/Soldier";
import type { PixelWorld } from "../world/PixelWorld";
import type { InfiltrateWorld } from "../world/InfiltrateWorld";
import { circleIsClear } from "./PhysicsSystem";

/**
 * INFILTRATE squad behavior. Soldiers never bounce around. The default
 * behavior is a **sweep**: the squad holds a shared sweep line across the
 * corridor and clears every block behind it, across the full width, before
 * the line moves on. Each soldier works its own stretch of the width, moves
 * to its weapon's preferred range from the block it is shooting, and steers
 * there with smooth acceleration and braking. The Blight wall closing in
 * pushes the line forward early.
 *
 * Being stuck against a block winds up a dash: the soldier backs off and
 * slams into it, which is where Escape's bounce upgrades now trigger.
 */
export const SQUAD = {
  /** Top walking speed as a share of the soldier's Escape bounce speed. */
  walkMult: 0.42,
  /** Acceleration (world units/s²) as a multiple of top walking speed. */
  accelMult: 5,
  /** Start braking this many world units from the goal. */
  brakeRadius: 14,
  /** Max facing turn rate (radians/s). */
  turnRate: 11,
  /** Dash speed as a multiple of walking speed. */
  dashMult: 6,
  /** Seconds stuck before a dash winds up (shorter with Katana dash upgrades). */
  dashInterval: 1.6,
  /** Back-off distance (world units) before a dash. */
  dashBackoff: 5,
  /** Ram damage per dash as a multiple of the soldier's base hit. */
  ramMult: 3,
  /** Retarget interval (s). */
  retarget: 0.2,
  /** Search radius for targets (cells). */
  searchCells: 30,
  /** Lane spacing for the starting formation (cells). */
  laneGap: 4,
  /** Sweep line: starts this far past the landing (cells). */
  sweepStart: 12,
  /** Depth of the strip just behind the sweep line that must be cleared (cells). */
  sweepDepth: 5,
  /** The line advances once less than this share of the squad's swath is solid. */
  sweepClearShare: 0.45,
  /** Cells the line moves per advance. */
  sweepStep: 2,
  /** Each soldier clears a stretch of the width this many cells either side of its lane (clamped). */
  laneHalfMin: 3,
  laneHalfMax: 6,
  /** Seconds between sweep checks. */
  sweepCheck: 0.25,
  /** Wall this close (cells) behind the rearmost soldier hurries the line on... */
  wallPressure: 12,
  /** ...once less than this share of the swath is solid. */
  pressedClearShare: 0.75,
  /** How strongly soldiers prefer blocks in their own stretch of the width. */
  laneAffinity: 0.35,
  /** Focus fire lasts this long after a tap (s). */
  focusSeconds: 4,
  /** Soldiers farther than this from a focus point ignore it (cells). */
  focusRangeCells: 45,
} as const;

/** Preferred distance (cells) a soldier keeps from the block it shoots. */
export const WEAPON_RANGE: Readonly<Record<WeaponType, number>> = {
  katana: 1.4,
  flamethrower: 2.6,
  shotgun: 3.5,
  squelch: 4.5,
  shuriken: 5,
  pistol: 6,
  assault_rifle: 8,
  rocket_launcher: 9,
  sniper_rifle: 12,
};

/** A soldier's own engagement range: its weapon's, give or take a fifth by slot. */
export function engagementRange(s: Soldier, cellSize: number): number {
  const base = WEAPON_RANGE[s.weapon] ?? 6;
  const jitter = 0.8 + 0.4 * hash2(s.slotIndex, 17, 911);
  return base * jitter * cellSize;
}

export interface SquadTarget {
  x: number;
  y: number;
  kind: "block" | "blight" | "focus" | "vault" | "none";
}

interface SoldierState {
  target: SquadTarget;
  retarget: number;
  /** Smoothed walking velocity (world units/s), separate from the weapon's s.vx/vy. */
  vx: number;
  vy: number;
  stuck: number;
  /** 0 = walking, 1 = backing off, 2 = charging. */
  dash: 0 | 1 | 2;
  dashT: number;
  dashDx: number;
  dashDy: number;
  /** Cross-corridor position of this soldier's stretch of the width (world units). */
  lane: number;
  /** Half-width (cells) of the stretch this soldier clears. */
  laneHalf: number;
  /** Small idle drift phase so a soldier at range never stands perfectly still. */
  phase: number;
}

export interface SquadEvents {
  /** A dash hit a block: normal (nx, ny) points back toward the soldier. */
  onDashImpact?(s: Soldier, nx: number, ny: number, cx: number, cy: number): void;
  onDashStart?(s: Soldier): void;
  vaultTarget?(s: Soldier): SquadTarget | null;
}

export interface FocusPoint {
  x: number;
  y: number;
  t: number;
}

export class InfiltrateSquad {
  private readonly state = new Map<number, SoldierState>();
  focus: FocusPoint | null = null;
  /** Shorter dash wind-up (seconds) from upgrades. */
  dashInterval: number = SQUAD.dashInterval;
  /** Along-axis cell the squad is clearing up to (exclusive). */
  sweepLine: number;
  private sweepT = 0;

  constructor(private readonly world: PixelWorld, private readonly inf: InfiltrateWorld, private readonly events: SquadEvents = {}, start = 14) {
    this.sweepLine = start + SQUAD.sweepStart;
  }

  reset(start = 14): void {
    this.state.clear();
    this.focus = null;
    this.sweepLine = start + SQUAD.sweepStart;
    this.sweepT = 0;
  }

  /** Forward unit vector along the corridor. */
  get fx(): number { return this.inf.axis === "x" ? 1 : 0; }
  get fy(): number { return this.inf.axis === "y" ? 1 : 0; }

  private crossOfPoint(x: number, y: number): number { return this.inf.axis === "x" ? y : x; }

  /** Give each soldier its own stretch of the corridor's width, by deploy slot. */
  assignLanes(soldiers: readonly Soldier[]): void {
    const alive = soldiers.filter((s) => s.alive).sort((a, b) => a.slotIndex - b.slotIndex);
    const n = alive.length;
    const cs = this.world.cellSize;
    const lo = (this.inf.c0 + 2) * cs, hi = (this.inf.c1 - 1) * cs;
    const half = Math.max(SQUAD.laneHalfMin, Math.min(SQUAD.laneHalfMax, this.inf.band / (2 * Math.max(1, n))));
    alive.forEach((s, k) => {
      const st = this.stateOf(s);
      st.lane = n === 1 ? (lo + hi) / 2 : lo + ((k + 0.5) / n) * (hi - lo);
      st.laneHalf = half;
    });
  }

  stateOf(s: Soldier): SoldierState {
    let st = this.state.get(s.id);
    if (!st) {
      st = {
        target: { x: s.x + this.fx * 40, y: s.y + this.fy * 40, kind: "none" },
        retarget: 0, vx: 0, vy: 0, stuck: 0, dash: 0, dashT: 0, dashDx: 0, dashDy: 0,
        lane: this.inf.crossCenter, laneHalf: SQUAD.laneHalfMax, phase: hash2(s.id, 3, 77) * Math.PI * 2,
      };
      this.state.set(s.id, st);
    }
    return st;
  }

  /** Tap: concentrate fire on a spot for a few seconds. */
  setFocus(x: number, y: number): void {
    this.focus = { x, y, t: SQUAD.focusSeconds };
  }

  /** Move every tracked position back after a strip rebase. */
  shift(dx: number, dy: number): void {
    for (const st of this.state.values()) {
      st.target.x -= dx; st.target.y -= dy;
      st.lane -= this.inf.axis === "x" ? dy : dx;
    }
    if (this.focus) { this.focus.x -= dx; this.focus.y -= dy; }
    this.sweepLine -= Math.round((this.inf.axis === "x" ? dx : dy) / this.world.cellSize);
  }

  update(dt: number, soldiers: readonly Soldier[]): void {
    if (this.focus && (this.focus.t -= dt) <= 0) this.focus = null;
    this.sweepT -= dt;
    if (this.sweepT <= 0) {
      this.sweepT = SQUAD.sweepCheck;
      this.updateSweep(soldiers);
    }
    for (const s of soldiers) if (s.alive) this.updateSoldier(s, dt);
  }

  /**
   * Share of the squad's swath (every living soldier's stretch of the width)
   * just behind the sweep line that is still solid (0..1). With no soldiers
   * given, the whole corridor width counts.
   */
  sweepSolidShare(soldiers: readonly Soldier[] = []): number {
    const w = this.world, inf = this.inf, cs = w.cellSize;
    const covered = new Uint8Array(inf.c1 + 1);
    let any = false;
    for (const s of soldiers) {
      if (!s.alive) continue;
      const st = this.stateOf(s);
      const mid = Math.floor(st.lane / cs);
      for (let c = Math.max(inf.c0, mid - Math.ceil(st.laneHalf)); c <= Math.min(inf.c1, mid + Math.ceil(st.laneHalf)); c++) covered[c] = 1;
      any = true;
    }
    let solid = 0, total = 0;
    const a0 = Math.max(0, this.sweepLine - SQUAD.sweepDepth);
    for (let a = a0; a < this.sweepLine && a < inf.length; a++) {
      for (let c = inf.c0; c <= inf.c1; c++) {
        if (any && !covered[c]) continue;
        const cx = inf.cx(a, c), cy = inf.cy(a, c);
        total++;
        if (w.anySolidInCell(cx, cy) && !w.isBlightAt(cx, cy)) solid++;
      }
    }
    return total ? solid / total : 0;
  }

  /** Move the sweep line on once its strip is clear, or when the wall closes in. */
  updateSweep(soldiers: readonly Soldier[]): void {
    const cs = this.world.cellSize;
    let rear = Infinity, lead = -Infinity;
    for (const s of soldiers) {
      if (!s.alive) continue;
      const a = this.inf.along(s.x, s.y) / cs;
      rear = Math.min(rear, a);
      lead = Math.max(lead, a);
    }
    if (!Number.isFinite(rear)) return;
    // Never run the line ahead of the squad's reach.
    if (this.sweepLine > lead + SQUAD.sweepDepth + 4) return;
    // With the wall close behind, the squad settles for a rougher clear.
    const pressed = rear - this.inf.maxFront() < SQUAD.wallPressure;
    const share = pressed ? SQUAD.pressedClearShare : SQUAD.sweepClearShare;
    if (this.sweepSolidShare(soldiers) < share) {
      this.sweepLine = Math.min(this.inf.genFront - 4, this.sweepLine + SQUAD.sweepStep);
    }
  }

  /**
   * Best block to clear for a soldier: inside the swept zone (behind the
   * sweep line, ahead of the wall), nearest first, favoring the soldier's own
   * stretch of the width. Also the nearest Blight cell, to fend the wall off.
   */
  findTargets(x: number, y: number, lane = this.crossOfPoint(x, y), laneHalf = Infinity): { block: SquadTarget | null; blight: SquadTarget | null; blockDist: number; blightDist: number } {
    const w = this.world;
    const inf = this.inf;
    const cs = w.cellSize;
    const ox = Math.floor(x / cs), oy = Math.floor(y / cs);
    // Work the strip at the sweep line; leftovers far behind are left to the wall.
    const minA = Math.max(inf.maxFront() + 2, this.sweepLine - SQUAD.sweepDepth - 3);
    let best = Infinity, bestI = -1;
    let bestB = Infinity, bestBI = -1;
    const R = SQUAD.searchCells;
    for (let r = 0; r <= R; r++) {
      // Past the best block's score radius nothing farther can win.
      if (bestI >= 0 && r > Math.sqrt(best) / cs + 1.5) break;
      for (let dy = -r; dy <= r; dy++) {
        const edge = dy === -r || dy === r;
        for (let dx = -r; dx <= r; dx += edge ? 1 : 2 * r || 1) {
          const cx = ox + dx, cy = oy + dy;
          if (cx < 0 || cy < 0 || cx >= w.width || cy >= w.height) continue;
          const i = cy * w.width + cx;
          if (w.boundary[i] || !w.anySolidInCell(cx, cy)) continue;
          const px = (cx + 0.5) * cs - x, py = (cy + 0.5) * cs - y;
          const d2 = px * px + py * py;
          if (w.isBlightAt(cx, cy)) {
            if (d2 < bestB) { bestB = d2; bestBI = i; }
            continue;
          }
          const a = inf.alongOf(cx, cy);
          if (a >= this.sweepLine || a < minA) continue;
          const off = (inf.crossOf(cx, cy) + 0.5) * cs - lane;
          // Blocks well outside this soldier's stretch belong to someone else.
          if (Math.abs(off) > (laneHalf + 2) * cs) continue;
          const score = d2 + off * off * SQUAD.laneAffinity;
          if (score < best) { best = score; bestI = i; }
        }
      }
    }
    const toTarget = (i: number, kind: SquadTarget["kind"]): SquadTarget => {
      const cx = i % w.width, cy = (i - cx) / w.width;
      return { x: (cx + 0.5) * cs, y: (cy + 0.5) * cs, kind };
    };
    const block = bestI >= 0 ? toTarget(bestI, "block") : null;
    return {
      block,
      blight: bestBI >= 0 ? toTarget(bestBI, "blight") : null,
      blockDist: block ? Math.hypot(block.x - x, block.y - y) : Infinity,
      blightDist: Math.sqrt(bestB),
    };
  }

  /** Pick what a soldier shoots at: focus point, closer of block / Blight, or the sweep line ahead. */
  chooseTarget(s: Soldier): SquadTarget {
    const f = this.focus;
    if (f && Math.hypot(f.x - s.x, f.y - s.y) <= SQUAD.focusRangeCells * this.world.cellSize) {
      return { x: f.x, y: f.y, kind: "focus" };
    }
    const st = this.stateOf(s);
    let t = this.findTargets(s.x, s.y, st.lane, st.laneHalf);
    // A stretch with nothing left: help out anywhere in the zone.
    if (!t.block) t = this.findTargets(s.x, s.y, st.lane);
    const vault = this.events.vaultTarget?.(s);
    if (vault && Math.hypot(vault.x - s.x, vault.y - s.y) <= t.blightDist) return vault;
    if (t.blight && t.blightDist < t.blockDist) return t.blight;
    if (t.block) return t.block;
    // Nothing left in reach: head for the sweep line in this soldier's stretch.
    const cs = this.world.cellSize;
    const along = (this.sweepLine - 1) * cs;
    return this.inf.axis === "x"
      ? { x: along, y: st.lane, kind: "none" }
      : { x: st.lane, y: along, kind: "none" };
  }

  private clear(x: number, y: number, r: number): boolean {
    return circleIsClear(this.world, x, y, r);
  }

  /** Where a soldier wants to stand: at its range from the target, inside the cleared zone. */
  private goalFor(s: Soldier, st: SoldierState, range: number): { x: number; y: number } {
    const t = st.target;
    const cs = this.world.cellSize;
    let gx: number, gy: number;
    if (t.kind === "none") {
      gx = t.x; gy = t.y;
    } else {
      const dx = s.x - t.x, dy = s.y - t.y;
      const d = Math.hypot(dx, dy) || 1;
      const want = t.kind === "focus" ? Math.max(range, 6 * cs) : range;
      if (d <= want * 1.15 && d >= want * 0.6) {
        // In range: hold, with a slow idle sway so nobody freezes like a turret.
        const sway = Math.sin(st.phase) * cs * 0.6;
        gx = s.x + (-dy / d) * sway * 0.1;
        gy = s.y + (dx / d) * sway * 0.1;
      } else {
        gx = t.x + (dx / d) * want;
        gy = t.y + (dy / d) * want;
      }
    }
    // Stay behind the sweep line and clear of the wall.
    const inf = this.inf;
    const maxA = (this.sweepLine - 0.5) * cs, minA = (inf.maxFront() + 1.5) * cs;
    const along = inf.along(s.x, s.y);
    const targetAlong = inf.along(t.x, t.y);
    // Sweep the side of an open hall while walking. Holding weapon range
    // against nearby furniture would pin the squad even with open floor ahead.
    if (t.kind === "block" && maxA - along >= 3 * cs && targetAlong < along + 2 * cs &&
        this.clear(s.x + this.fx * cs, s.y + this.fy * cs, s.radius) &&
        this.clear(s.x + this.fx * 2 * cs, s.y + this.fy * 2 * cs, s.radius)) {
      gx = s.x + this.fx * 2 * cs;
      gy = s.y + this.fy * 2 * cs;
    }
    if (inf.axis === "x") gx = Math.max(minA, Math.min(maxA, gx));
    else gy = Math.max(minA, Math.min(maxA, gy));
    return { x: gx, y: gy };
  }

  /** Move by (dx, dy), sliding along walls. Returns the distance actually moved. */
  private moveSlide(s: Soldier, st: SoldierState, dx: number, dy: number): number {
    const r = s.radius;
    const x0 = s.x, y0 = s.y;
    if (this.clear(s.x + dx, s.y + dy, r)) { s.x += dx; s.y += dy; }
    else {
      if (dx !== 0 && this.clear(s.x + dx, s.y, r)) s.x += dx; else st.vx *= 0.3;
      if (dy !== 0 && this.clear(s.x, s.y + dy, r)) s.y += dy; else st.vy *= 0.3;
    }
    return Math.hypot(s.x - x0, s.y - y0);
  }

  private updateSoldier(s: Soldier, dt: number): void {
    const st = this.stateOf(s);
    const cs = this.world.cellSize;
    st.phase += dt * 0.9;
    st.retarget -= dt;
    if (st.retarget <= 0) {
      st.retarget = SQUAD.retarget * (0.8 + 0.4 * hash2(s.id, Math.floor(st.phase * 10), 5));
      const next = this.chooseTarget(s);
      // Stick with a block still standing unless the new pick is clearly better,
      // so soldiers finish what they start instead of flicking between targets.
      const cur = st.target;
      const keep = cur.kind === "block" && next.kind === "block"
        && this.world.anySolidInCell(Math.floor(cur.x / cs), Math.floor(cur.y / cs))
        && this.inf.alongOf(Math.floor(cur.x / cs), Math.floor(cur.y / cs)) < this.sweepLine
        && Math.hypot(cur.x - s.x, cur.y - s.y) <= Math.hypot(next.x - s.x, next.y - s.y) + cs * 1.5;
      if (!keep) st.target = next;
    }
    const walk = s.speed * SQUAD.walkMult;
    const r = s.radius;

    if (st.dash === 1) {
      // Back off a step, then charge.
      st.dashT -= dt;
      const step = walk * 2 * dt;
      if (this.clear(s.x - st.dashDx * step, s.y - st.dashDy * step, r)) { s.x -= st.dashDx * step; s.y -= st.dashDy * step; }
      if (st.dashT <= 0) st.dash = 2;
    } else if (st.dash === 2) {
      const step = walk * SQUAD.dashMult * dt;
      const fx = st.dashDx, fy = st.dashDy;
      if (this.clear(s.x + fx * step, s.y + fy * step, r)) {
        s.x += fx * step; s.y += fy * step;
      } else {
        let lo = 0, hi = step;
        for (let k = 0; k < 6; k++) {
          const mid = (lo + hi) / 2;
          if (this.clear(s.x + fx * mid, s.y + fy * mid, r)) lo = mid; else hi = mid;
        }
        s.x += fx * lo; s.y += fy * lo;
        const hx = Math.floor((s.x + fx * (r + 1)) / cs), hy = Math.floor((s.y + fy * (r + 1)) / cs);
        this.events.onDashImpact?.(s, -fx, -fy, hx, hy);
        st.dash = 0;
        st.stuck = 0;
        st.vx = -fx * walk * 0.6; st.vy = -fy * walk * 0.6;
      }
      st.dashT -= dt;
      if (st.dash === 2 && st.dashT < -0.6) st.dash = 0;
    } else {
      // Steer: arrive at the goal with smooth acceleration and braking.
      const range = engagementRange(s, cs);
      const goal = this.goalFor(s, st, range);
      const gx = goal.x - s.x, gy = goal.y - s.y;
      const gd = Math.hypot(gx, gy);
      const speed = gd < 0.5 ? 0 : walk * Math.min(1, gd / SQUAD.brakeRadius);
      const wantVx = gd > 1e-6 ? (gx / gd) * speed : 0;
      const wantVy = gd > 1e-6 ? (gy / gd) * speed : 0;
      const maxDv = walk * SQUAD.accelMult * dt;
      const dvx = wantVx - st.vx, dvy = wantVy - st.vy;
      const dv = Math.hypot(dvx, dvy);
      const k = dv > maxDv ? maxDv / dv : 1;
      st.vx += dvx * k;
      st.vy += dvy * k;
      const moved = this.moveSlide(s, st, st.vx * dt, st.vy * dt);
      // Pushing at a wall without getting anywhere winds up a dash into it.
      if (speed > walk * 0.3 && moved < walk * dt * 0.15) st.stuck += dt;
      else st.stuck = Math.max(0, st.stuck - dt * 2);
      if (st.stuck >= this.dashInterval && (st.target.kind === "block" || st.target.kind === "none")) {
        const tx = st.target.x - s.x, ty = st.target.y - s.y;
        const td = Math.hypot(tx, ty) || 1;
        st.dash = 1;
        st.dashDx = tx / td; st.dashDy = ty / td;
        st.dashT = SQUAD.dashBackoff / (walk * 2);
        st.stuck = 0;
        st.vx = 0; st.vy = 0;
        this.events.onDashStart?.(s);
      }
    }

    // Weapons fire along the facing angle while the soldier stands "still";
    // facing turns toward the target at a limited rate.
    s.vx = 0;
    s.vy = 0;
    const want = Math.atan2(st.target.y - s.y, st.target.x - s.x);
    if (!Number.isFinite(s.facingAngle)) s.facingAngle = want;
    let diff = want - s.facingAngle;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    const maxTurn = SQUAD.turnRate * dt;
    s.facingAngle += Math.max(-maxTurn, Math.min(maxTurn, diff));
  }

  /** The smoothed walking velocity of a soldier (for tests and effects). */
  velocityOf(s: Soldier): { vx: number; vy: number } {
    const st = this.stateOf(s);
    return { vx: st.vx, vy: st.vy };
  }
}
