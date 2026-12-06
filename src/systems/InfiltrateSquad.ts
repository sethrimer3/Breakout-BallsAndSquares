import type { Soldier } from "../entities/Soldier";
import type { PixelWorld } from "../world/PixelWorld";
import type { InfiltrateWorld } from "../world/InfiltrateWorld";
import { circleIsClear } from "./PhysicsSystem";

/**
 * INFILTRATE squad behavior. Soldiers never bounce around: they walk forward
 * along the corridor, aim at the nearest block ahead (or at the Blight wall
 * behind them when it is closer), and stop to dig when the way is shut.
 * Being stuck against a block winds up a dash: the soldier backs off a step
 * and slams into it, which is where Escape's bounce upgrades now trigger.
 */
export const SQUAD = {
  /** Walking speed as a share of the soldier's Escape bounce speed. */
  walkMult: 0.36,
  /** Dash speed as a multiple of walking speed. */
  dashMult: 6,
  /** Seconds blocked before a dash winds up (shorter with Katana dash upgrades). */
  dashInterval: 1.6,
  /** Back-off distance (world units) before a dash. */
  dashBackoff: 5,
  /** Ram damage per dash as a multiple of the soldier's base hit. */
  ramMult: 3,
  /** Retarget interval (s). */
  retarget: 0.12,
  /** Search radius for targets (cells). */
  searchCells: 26,
  /** Gap between soldier lanes across the corridor (cells). */
  laneGap: 4,
  /** How far ahead (cells) soldiers look for a gap to slip through. */
  gapProbe: 7,
  /** Focus fire lasts this long after a tap (s). */
  focusSeconds: 4,
  /** Soldiers farther than this from a focus point ignore it (cells). */
  focusRangeCells: 45,
} as const;

/** Extra weight on sideways distance when picking the nearest block. */
const SIDE_PENALTY = 0.6;

export interface SquadTarget {
  x: number;
  y: number;
  kind: "block" | "blight" | "focus" | "none";
}

interface SoldierState {
  target: SquadTarget;
  retarget: number;
  blocked: number;
  /** 0 = walking, 1 = backing off, 2 = charging. */
  dash: 0 | 1 | 2;
  dashT: number;
  lane: number;
}

export interface SquadEvents {
  /** A dash hit a block: normal (nx, ny) points back toward the soldier. */
  onDashImpact?(s: Soldier, nx: number, ny: number, cx: number, cy: number): void;
  onDashStart?(s: Soldier): void;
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

  constructor(private readonly world: PixelWorld, private readonly inf: InfiltrateWorld, private readonly events: SquadEvents = {}) {}

  reset(): void {
    this.state.clear();
    this.focus = null;
  }

  /** Forward unit vector along the corridor. */
  get fx(): number { return this.inf.axis === "x" ? 1 : 0; }
  get fy(): number { return this.inf.axis === "y" ? 1 : 0; }

  /** Spread squad members over lanes across the corridor, by deploy slot. */
  assignLanes(soldiers: readonly Soldier[]): void {
    const alive = soldiers.filter((s) => s.alive);
    const n = alive.length;
    const center = this.inf.crossCenter;
    const cs = this.world.cellSize;
    const half = (this.inf.band / 2 - 3) * cs;
    alive.forEach((s, k) => {
      const offset = (k - (n - 1) / 2) * SQUAD.laneGap * cs;
      this.stateOf(s).lane = center + Math.max(-half, Math.min(half, offset));
    });
  }

  stateOf(s: Soldier): SoldierState {
    let st = this.state.get(s.id);
    if (!st) {
      st = { target: { x: s.x + this.fx * 40, y: s.y + this.fy * 40, kind: "none" }, retarget: 0, blocked: 0, dash: 0, dashT: 0, lane: this.inf.crossCenter };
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
  }

  update(dt: number, soldiers: readonly Soldier[]): void {
    if (this.focus && (this.focus.t -= dt) <= 0) this.focus = null;
    for (const s of soldiers) if (s.alive) this.updateSoldier(s, dt);
  }

  /**
   * Nearest solid block ahead of (or beside) a point and nearest Blight cell
   * anywhere, within `searchCells`. Indestructible corridor walls are skipped.
   */
  findTargets(x: number, y: number): { block: SquadTarget | null; blight: SquadTarget | null; blockDist: number; blightDist: number } {
    const w = this.world;
    const cs = w.cellSize;
    const ox = Math.floor(x / cs), oy = Math.floor(y / cs);
    const fx = this.fx, fy = this.fy;
    let best = Infinity, bestI = -1;
    let bestB = Infinity, bestBI = -1;
    const R = SQUAD.searchCells;
    for (let r = 0; r <= R; r++) {
      // Past the nearest block, nothing farther (block or Blight) can win.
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
          // Blocks behind the soldier are left for the Blight; blocks ahead
          // beat blocks off to the side at the same distance.
          const ahead = px * fx + py * fy;
          if (ahead < 0) continue;
          const score = d2 + (d2 - ahead * ahead) * SIDE_PENALTY;
          if (score < best) { best = score; bestI = i; }
        }
      }
    }
    const toTarget = (i: number, kind: SquadTarget["kind"]): SquadTarget => {
      const cx = i % w.width, cy = (i - cx) / w.width;
      return { x: (cx + 0.5) * cs, y: (cy + 0.5) * cs, kind };
    };
    return {
      block: bestI >= 0 ? toTarget(bestI, "block") : null,
      blight: bestBI >= 0 ? toTarget(bestBI, "blight") : null,
      blockDist: bestI >= 0 ? Math.hypot(((bestI % w.width) + 0.5) * cs - x, (Math.floor(bestI / w.width) + 0.5) * cs - y) : Infinity,
      blightDist: Math.sqrt(bestB),
    };
  }

  /** Pick what a soldier shoots at: focus point, closer of block / Blight, or straight ahead. */
  chooseTarget(s: Soldier): SquadTarget {
    const f = this.focus;
    if (f && Math.hypot(f.x - s.x, f.y - s.y) <= SQUAD.focusRangeCells * this.world.cellSize) {
      return { x: f.x, y: f.y, kind: "focus" };
    }
    const t = this.findTargets(s.x, s.y);
    if (t.blight && t.blightDist < t.blockDist) return t.blight;
    if (t.block) return t.block;
    return { x: s.x + this.fx * 80, y: s.y + this.fy * 80, kind: "none" };
  }

  private clear(x: number, y: number, r: number): boolean {
    return circleIsClear(this.world, x, y, r);
  }

  private updateSoldier(s: Soldier, dt: number): void {
    const st = this.stateOf(s);
    const fx = this.fx, fy = this.fy;
    const cs = this.world.cellSize;
    st.retarget -= dt;
    if (st.retarget <= 0) {
      st.retarget = SQUAD.retarget;
      st.target = this.chooseTarget(s);
    }
    const walk = s.speed * SQUAD.walkMult;
    const r = s.radius;

    if (st.dash === 1) {
      // Back off a step, then charge.
      st.dashT -= dt;
      const step = walk * 2 * dt;
      if (this.clear(s.x - fx * step, s.y - fy * step, r)) { s.x -= fx * step; s.y -= fy * step; }
      if (st.dashT <= 0) st.dash = 2;
    } else if (st.dash === 2) {
      const step = walk * SQUAD.dashMult * dt;
      if (this.clear(s.x + fx * step, s.y + fy * step, r)) {
        s.x += fx * step; s.y += fy * step;
      } else {
        // Slide flush, then hit.
        let lo = 0, hi = step;
        for (let k = 0; k < 6; k++) {
          const mid = (lo + hi) / 2;
          if (this.clear(s.x + fx * mid, s.y + fy * mid, r)) lo = mid; else hi = mid;
        }
        s.x += fx * lo; s.y += fy * lo;
        const hx = Math.floor((s.x + fx * (r + 1)) / cs), hy = Math.floor((s.y + fy * (r + 1)) / cs);
        this.events.onDashImpact?.(s, -fx, -fy, hx, hy);
        st.dash = 0;
        st.blocked = 0;
      }
      st.dashT -= dt;
      if (st.dash === 2 && st.dashT < -0.6) st.dash = 0;
    } else {
      const step = walk * dt;
      if (this.clear(s.x + fx * step, s.y + fy * step, r)) {
        s.x += fx * step; s.y += fy * step;
        st.blocked = 0;
      } else {
        st.blocked += dt;
        this.slideTowardGap(s, step * 0.8);
        if (st.blocked >= this.dashInterval) {
          st.dash = 1;
          st.dashT = SQUAD.dashBackoff / (walk * 2);
          st.blocked = 0;
          this.events.onDashStart?.(s);
        }
      }
      // Drift back toward the soldier's lane when it is open.
      const cross = this.inf.axis === "x" ? s.y : s.x;
      const want = st.lane - cross;
      if (Math.abs(want) > 1 && st.blocked === 0) {
        const d = Math.sign(want) * Math.min(Math.abs(want), walk * 0.5 * dt);
        const nx = this.inf.axis === "x" ? s.x : s.x + d;
        const ny = this.inf.axis === "x" ? s.y + d : s.y;
        if (this.clear(nx, ny, r)) { s.x = nx; s.y = ny; }
      }
    }

    // Weapons fire along the facing angle while the soldier stands "still".
    s.vx = 0;
    s.vy = 0;
    s.facingAngle = Math.atan2(st.target.y - s.y, st.target.x - s.x);
  }

  /** Blocked: sidestep toward the nearest open lane ahead, if there is one close by. */
  private slideTowardGap(s: Soldier, step: number): void {
    const w = this.world;
    const cs = w.cellSize;
    const inf = this.inf;
    const a = Math.floor(inf.along(s.x, s.y) / cs) + 1;
    const c = Math.floor((inf.axis === "x" ? s.y : s.x) / cs);
    let dir = 0;
    for (let k = 1; k <= SQUAD.gapProbe && dir === 0; k++) {
      for (const sgn of [-1, 1]) {
        const cc = c + sgn * k;
        if (cc < inf.c0 || cc > inf.c1) continue;
        if (!w.anySolidInCell(inf.cx(a, cc), inf.cy(a, cc)) && !w.anySolidInCell(inf.cx(a - 1, cc), inf.cy(a - 1, cc))) { dir = sgn; break; }
      }
    }
    if (dir === 0) return;
    const nx = inf.axis === "x" ? s.x : s.x + dir * step;
    const ny = inf.axis === "x" ? s.y + dir * step : s.y;
    if (this.clear(nx, ny, s.radius)) { s.x = nx; s.y = ny; }
  }
}
