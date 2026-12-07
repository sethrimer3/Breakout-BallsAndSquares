import { describe, expect, it } from "vitest";
import {
  FLOOR_MAT, floorMaterialOf, floorWear, HEIGHT_PERIOD, metalColor, metalHeight, PLATE, plateMissing, stoneColor, stoneHeight,
} from "../src/rendering/floorMaterials";
import { DECOR } from "../src/world/LabDetails";

describe("Floor materials", () => {
  it("lays deck plates over the lab floors and stone under rock, walls and torn-up plates", () => {
    for (const d of [DECOR.floor, DECOR.cleanFloor, DECOR.grime, DECOR.guideLine, DECOR.blightFloor]) expect(floorMaterialOf(d)).toBe(FLOOR_MAT.metal);
    for (const d of [DECOR.none, DECOR.cleanWall, DECOR.grimeWall, DECOR.missingTile]) expect(floorMaterialOf(d)).toBe(FLOOR_MAT.stone);
    expect(floorMaterialOf(DECOR.bench)).toBe(FLOOR_MAT.plain);
  });

  it("repeats both height patterns over the relief's period", () => {
    for (let y = -20; y < 40; y += 3) {
      for (let x = -20; x < 40; x += 5) {
        expect(metalHeight(x + HEIGHT_PERIOD, y)).toBeCloseTo(metalHeight(x, y), 6);
        expect(metalHeight(x, y - HEIGHT_PERIOD)).toBeCloseTo(metalHeight(x, y), 6);
        expect(stoneHeight(x + HEIGHT_PERIOD, y + HEIGHT_PERIOD)).toBeCloseTo(stoneHeight(x, y), 6);
      }
    }
  });

  it("sinks deck seams and mortar joints below the faces", () => {
    expect(metalHeight(0, 7)).toBe(0);
    expect(metalHeight(PLATE * 3, 5)).toBe(0);
    expect(metalHeight(8, 8)).toBeGreaterThan(0.85);
    expect(stoneHeight(0, 0)).toBe(0);
    expect(stoneHeight(8, 4)).toBeGreaterThan(0.6);
    const c: [number, number, number] = [0, 0, 0];
    const seam = metalColor(0, 9, 0, 1, c)[0];
    expect(metalColor(8, 9, 0, 1, c)[0]).toBeGreaterThan(seam * 2);
    const mortar = stoneColor(0, 0, c)[0];
    expect(stoneColor(8, 4, c)[0]).toBeGreaterThan(mortar * 1.5);
  });

  it("dirties the deck with wear", () => {
    const c: [number, number, number] = [0, 0, 0];
    let clean = 0, worn = 0;
    for (let y = 1; y < 64; y++) for (let x = 1; x < 64; x++) {
      if (x % PLATE === 0 || y % PLATE === 0) continue;
      clean += metalColor(x, y, 0, 3, c)[0];
      worn += metalColor(x, y, 1, 3, c)[0];
    }
    expect(worn).toBeLessThan(clean * 0.8);
  });

  it("tears up plates only in decayed areas", () => {
    let low = 0, high = 0;
    for (let i = 0; i < 2000; i++) {
      if (plateMissing(i, i * 7, 0.5, 1)) low++;
      if (plateMissing(i, i * 7, 1, 1)) high++;
    }
    expect(low).toBe(0);
    expect(high / 2000).toBeGreaterThan(0.1);
    expect(high / 2000).toBeLessThan(0.3);
  });

  it("blends wear across a doorway instead of switching at it", () => {
    const width = 30, height = 5;
    const decor = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) decor[y * width + x] = x < 15 ? DECOR.cleanFloor : DECOR.grime;
    const wear = floorWear({ width, height, decor }, 0, 0, width - 1, height - 1);
    const at = (x: number): number => wear.data[2 * width + x];
    expect(at(2)).toBe(0);
    expect(at(27)).toBe(1);
    expect(at(14)).toBeGreaterThan(0.2);
    expect(at(14)).toBeLessThan(0.8);
    for (let x = 1; x < width; x++) expect(at(x)).toBeGreaterThanOrEqual(at(x - 1));
    // A block reads the same as the whole floor at the same cells.
    const part = floorWear({ width, height, decor }, 10, 1, 20, 3);
    for (let x = 10; x <= 20; x++) expect(part.data[1 * part.width + (x - 10)]).toBeCloseTo(at(x), 6);
  });
});
