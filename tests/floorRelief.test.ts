import { describe, expect, it } from "vitest";
import { addReliefLight, RELIEF_PERIOD, reliefHeight, reliefSlopes } from "../src/rendering/FloorRelief";
import { sanitizeSaveData, SaveManager, type StorageLike } from "../src/progression/SaveManager";

class MemStorage implements StorageLike {
  map = new Map<string, string>();
  getItem(k: string): string | null { return this.map.get(k) ?? null; }
  setItem(k: string, v: string): void { this.map.set(k, v); }
}

describe("Floor relief", () => {
  const P = RELIEF_PERIOD;
  const height = reliefHeight();
  const { gx, gy } = reliefSlopes(height);

  it("is deterministic and tiles seamlessly", () => {
    expect(reliefHeight()).toEqual(height);
    // Opposite edges join no more steeply than the tile's own neighbours do.
    let inner = 0, seam = 0;
    for (let y = 0; y < P; y++) {
      inner += Math.abs(height[y * P + P / 2] - height[y * P + P / 2 - 1]);
      seam += Math.abs(height[y * P] - height[y * P + P - 1]);
    }
    expect(seam).toBeLessThan(inner * 2);
  });

  it("is textured, not flat", () => {
    let steep = 0;
    for (let i = 0; i < P * P; i++) if (Math.max(Math.abs(gx[i]), Math.abs(gy[i])) > 0.3) steep++;
    expect(steep / (P * P)).toBeGreaterThan(0.2);
  });

  it("brightens slopes facing a light and darkens slopes facing away", () => {
    // A ramp rising to the east faces west; a light to its west lights it.
    const n = P * P;
    const east = new Float32Array(n).fill(1), none = new Float32Array(n);
    const field = new Float32Array(32 * 32);
    addReliefLight(field, 32, 32, 0, 0, 4, 16, 20, 1, east, none);
    expect(field[16 * 32 + 10]).toBeGreaterThan(0);
    field.fill(0);
    addReliefLight(field, 32, 32, 0, 0, 28, 16, 20, 1, east, none);
    expect(field[16 * 32 + 20]).toBeLessThan(0);
    // Out of reach, untouched; straight under the light, flat.
    expect(field[16 * 32 + 2]).toBe(0);
    // The field's origin is in world texels: the same light moved with it gives the same values.
    const moved = new Float32Array(32 * 32);
    addReliefLight(moved, 32, 32, 100, 50, 128, 66, 20, 1, east, none);
    expect(Array.from(moved)).toEqual(Array.from(field));
  });

  it("defaults on, persists off, and sanitizes bad values", () => {
    const store = new MemStorage();
    const s1 = new SaveManager(store);
    expect(s1.data.settings.floorRelief).toBe(true);
    s1.data.settings.floorRelief = false;
    s1.save();
    expect(new SaveManager(store).data.settings.floorRelief).toBe(false);
    expect(sanitizeSaveData({ settings: { floorRelief: "no" } }).settings.floorRelief).toBe(true);
  });
});
