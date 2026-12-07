/**
 * Upgrade-tree power flicker, driven by the fluorescent audio envelope.
 *
 * Each audio spike re-rolls every element: some sit the spike out entirely,
 * the rest dim by their own depth, so the panel stutters piece by piece
 * instead of fading as one sheet.
 */
export const TREE_FLICKER = {
  /** Chance that an element ignores a given spike. */
  skipChance: 0.35,
  /** Deepest dim at full strength (opacity drops to 1 - maxDim). */
  maxDim: 0.88,
  /** Per-element depth range for elements that do flicker. */
  minDepth: 0.55,
  /** Strength that starts a new spike, and the level it must fall under first. */
  spikeOn: 0.3,
  spikeOff: 0.18,
} as const;

interface Roll { spike: number; skip: boolean; depth: number }

export class TreeFlicker {
  private spike = 0;
  private armed = true;
  private rolls = new WeakMap<object, Roll>();

  constructor(private rng: () => number = Math.random) {}

  /** Feed the current envelope strength (0..1); a rising edge starts a new spike. */
  update(strength: number): void {
    if (strength < TREE_FLICKER.spikeOff) this.armed = true;
    else if (this.armed && strength > TREE_FLICKER.spikeOn) {
      this.armed = false;
      this.spike++;
    }
  }

  /** Opacity multiplier for one element at the given strength. */
  level(el: object, strength: number): number {
    if (strength <= 0) return 1;
    let roll = this.rolls.get(el);
    if (!roll || roll.spike !== this.spike) {
      const skip = this.rng() < TREE_FLICKER.skipChance;
      const depth = TREE_FLICKER.minDepth + (1 - TREE_FLICKER.minDepth) * this.rng();
      roll = { spike: this.spike, skip, depth };
      this.rolls.set(el, roll);
    }
    if (roll.skip) return 1;
    return 1 - TREE_FLICKER.maxDim * roll.depth * Math.min(1, strength);
  }

  get spikeCount(): number { return this.spike; }
}
