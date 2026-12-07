import { describe, expect, it } from "vitest";
import { TREE_FLICKER, TreeFlicker } from "../src/ui/treeFlicker";

describe("upgrade tree flicker", () => {
  it("dims hard on a spike, and some elements sit each spike out", () => {
    let seed = 1;
    const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const f = new TreeFlicker(rng);
    const els = Array.from({ length: 200 }, () => ({}));
    f.update(1);
    const levels = els.map((el) => f.level(el, 1));
    const steady = levels.filter((l) => l === 1).length;
    expect(steady / els.length).toBeGreaterThan(TREE_FLICKER.skipChance - 0.12);
    expect(steady / els.length).toBeLessThan(TREE_FLICKER.skipChance + 0.12);
    // Flickering elements drop to well under half brightness.
    expect(Math.min(...levels)).toBeLessThan(0.25);
    expect(levels.filter((l) => l < 1).every((l) => l <= 1 - TREE_FLICKER.maxDim * TREE_FLICKER.minDepth + 1e-9)).toBe(true);
    // The same spike keeps each element's roll; silence restores everything.
    expect(els.map((el) => f.level(el, 1))).toEqual(levels);
    expect(els.every((el) => f.level(el, 0) === 1)).toBe(true);
  });

  it("re-rolls who flickers on each new spike", () => {
    let seed = 7;
    const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const f = new TreeFlicker(rng);
    const els = Array.from({ length: 60 }, () => ({}));
    f.update(0.9);
    const a = els.map((el) => f.level(el, 0.9) === 1);
    f.update(0.95); // still the same spike
    expect(f.spikeCount).toBe(1);
    f.update(0.05);
    f.update(0.9);
    expect(f.spikeCount).toBe(2);
    const b = els.map((el) => f.level(el, 0.9) === 1);
    expect(a).not.toEqual(b);
  });
});
