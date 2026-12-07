import { describe, expect, it } from "vitest";
import { addReliefLight, floorSlopeTiles, RELIEF_PERIOD, reliefHeight, reliefSlopes } from "../src/rendering/FloorRelief";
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

  it("gives each floor material its own slope tile, flat where there is none", () => {
    const tiles = floorSlopeTiles();
    const n = P * P;
    expect(tiles.gx.length).toBe(n * 4);
    const busy = (t: number): number => {
      let k = 0;
      for (let i = 0; i < n; i++) if (Math.abs(tiles.gx[t * n + i]) + Math.abs(tiles.gy[t * n + i]) > 0.2) k++;
      return k;
    };
    expect(busy(0)).toBe(0);
    for (const t of [1, 2, 3]) expect(busy(t)).toBeGreaterThan(n * 0.05);
    // A light reads the tile of each texel's own cell.
    const mats = new Uint8Array(8 * 8);
    const field = new Float32Array(32 * 32);
    addReliefLight(field, 32, 32, 0, 0, 16, 16, 30, 1, tiles.gx, tiles.gy, mats, 8);
    expect(field.every((v) => v === 0)).toBe(true);
    mats.fill(2);
    addReliefLight(field, 32, 32, 0, 0, 16, 16, 30, 1, tiles.gx, tiles.gy, mats, 8);
    expect(field.some((v) => v !== 0)).toBe(true);
  });

  it("preserves a fractional light across cropped material runs", () => {
    const { gx, gy } = floorSlopeTiles();
    const mat = new Uint8Array([0, 1, 2, 3, 2, 0, 1, 1, 2, 3, 0, 2, 1, 2, 3, 0]);
    const full = new Float32Array(16 * 16);
    addReliefLight(full, 16, 16, 0, 0, 6.8, 9.2, 7.4, 0.67, gx, gy, mat, 4);
    const cropped = new Float32Array(11 * 13);
    addReliefLight(cropped, 11, 13, 3, 2, 6.8, 9.2, 7.4, 0.67, gx, gy, mat, 4);
    for (let y = 0; y < 13; y++) {
      expect(cropped.slice(y * 11, (y + 1) * 11)).toEqual(full.slice((y + 2) * 16 + 3, (y + 2) * 16 + 14));
    }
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
