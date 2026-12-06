import { hash2, valueNoise } from "../core/math";
import { DECOR, decorateLab } from "./LabDetails";
import { placeLabEquipment } from "./LabEquipment";
import { CHAR_CELLS, placeHalls, type Blueprint } from "./labMap";
import { MAT, PixelWorld } from "./PixelWorld";
import { clearWallRect, paintWallRect, type LabCorridorSegment, type LabRoom } from "./WorldGenerator";
import { INFILTRATE_SECTION_CELLS as LENGTH, infiltrateMilestoneAt } from "./InfiltrateMilestones";

interface Collapse { start: number; length: number }

function collapseFor(group: number, seed: number): Collapse | null {
  const candidates = [1, 2, 3, 0].map((i) => group * 4 + i)
    .filter((section) => section !== 0 && !infiltrateMilestoneAt(section));
  if (candidates.length === 0) return null;
  const section = candidates[Math.floor(hash2(group, 0, seed + 51) * candidates.length)];
  const length = 45 + Math.floor(hash2(group, 1, seed + 51) * 17);
  return { start: section * LENGTH + Math.floor((LENGTH - length) / 2), length };
}

export function collapseStrength(distance: number, seed: number): number {
  const collapse = collapseFor(Math.floor(distance / (LENGTH * 4)), seed);
  if (!collapse) return 0;
  const { start, length } = collapse;
  const t = Math.max(0, Math.min(1, (distance - start + 1) / 9, (start + length - distance) / 9));
  return t * t * (3 - 2 * t);
}

export interface InfiltrateLabSection {
  world: PixelWorld;
  /** Air lanes kept clear of doors, rubble and equipment from one seam to the next. */
  passage: Uint8Array;
  milestoneCross: number;
}

function paintRect(world: PixelWorld, x0: number, y0: number, x1: number, y1: number, fn: (i: number) => void): void {
  for (let y = Math.max(0, y0); y <= Math.min(world.height - 1, y1); y++) {
    for (let x = Math.max(0, x0); x <= Math.min(world.width - 1, x1); x++) fn(y * world.width + x);
  }
}

/**
 * Stage one small plan in canonical along/across coordinates. Escape's hall
 * alignment, materials and dressing run only inside this scratch section.
 * The live grid gets none of this work until its corresponding slice streams.
 */
export function buildInfiltrateLab(section: number, band: number, cellSize: number, seed: number): InfiltrateLabSection {
  const world = new PixelWorld({ width: LENGTH, height: band, cellSize, roomSize: 0 });
  world.setStartRoom(-10, -10);
  const localSeed = Math.floor(hash2(section, 1, seed) * 0x100000000) >>> 0;
  const lanes = Math.max(1, Math.floor(band / (CHAR_CELLS * 2)));
  const span = band < CHAR_CELLS * 2 ? 1 : 2;
  const origin = { x0: 0, y0: Math.floor((band - lanes * span * CHAR_CELLS) / 2) };
  const main = Math.floor((lanes - 1) / 2);
  const blueprint: Blueprint = { rooms: [], halls: [] };
  const mandatory: Blueprint = { rooms: blueprint.rooms, halls: [] };
  const lines = Array.from({ length: lanes * span }, () => ".........");
  // Fix the seam stubs to the same line across sections. The other openings
  // use the normal Escape face alignment and bends.
  lines[main * span] = "=.......=";
  const ports: number[][] = [];
  const zone = Math.min(2, Math.floor(section * LENGTH / 170 / 2)) as LabRoom["zone"];
  for (let lane = 0; lane < lanes; lane++) {
    const row = lane * span;
    const first = 1 + Math.floor(hash2(section, lane + 2, seed) * 2);
    const second = 5 + Math.floor(hash2(section, lane + 19, seed) * 2);
    ports.push([first, second]);
    for (const col of [first, second]) {
      blueprint.rooms.push({ col, row, span, group: blueprint.rooms.length,
        kind: (section + lane + col) % 3 === 0 && span === 2 ? "tanks" : "room" });
    }
    if (lane === main) {
      mandatory.halls.push({ axis: "h", line: row, from: 0, to: first },
        { axis: "h", line: row, from: first + span - 1, to: second },
        { axis: "h", line: row, from: second + span - 1, to: 8 });
    } else blueprint.halls.push({ axis: "h", line: row, from: first + span - 1, to: second });
  }
  for (let lane = 1; lane < lanes; lane++) {
    for (let bank = 0; bank < 2; bank++) {
      const line = Math.max(ports[lane - 1][bank], ports[lane][bank]);
      blueprint.halls.push({ axis: "v", line, from: lane * span - 1, to: lane * span });
    }
  }
  const rooms: LabRoom[] = blueprint.rooms.map((r, id) => ({
    id, group: r.group, zone, kind: r.kind, size: r.span * CHAR_CELLS - 4,
    x: r.col * CHAR_CELLS + 2, y: origin.y0 + r.row * CHAR_CELLS + 2,
    wallThickness: 1 + Math.floor(hash2(section, id + 59, seed) * 2),
  }));
  const mainHalls = placeHalls(origin, mandatory, rooms, lines, localSeed);
  const sideHalls = placeHalls(origin, blueprint, rooms, lines, localSeed);
  const center = origin.y0 + main * span * CHAR_CELLS + 3;
  const entranceRoom = rooms[main * 2], exitRoom = rooms[main * 2 + 1];
  const entryAcross = entranceRoom.y + Math.floor(entranceRoom.size / 2);
  const exitAcross = exitRoom.y + Math.floor(exitRoom.size / 2) + (section % 2 && span === 2 ? 1 : 0);
  const route: LabCorridorSegment[] = [];
  const link = (a: number, c: number, b: number, d: number) => {
    const bend = (a + b) >> 1;
    route.push(
      { zone, axis: "h", x0: a, x1: bend + 1, y0: c - 1, y1: c + 1, width: 3, wallThickness: 1 },
      { zone, axis: "v", x0: bend - 1, x1: bend + 1, y0: Math.min(c, d) - 1, y1: Math.max(c, d) + 1, width: 3, wallThickness: 1 },
      { zone, axis: "h", x0: bend - 1, x1: b, y0: d - 1, y1: d + 1, width: 3, wallThickness: 1 },
    );
  };
  const entry = entranceRoom.x + Math.floor(entranceRoom.size / 2);
  const exit = exitRoom.x + Math.floor(exitRoom.size / 2);
  link(0, center, entry, entryAcross);
  link(entry, entryAcross, exit, exitAcross);
  link(exit, exitAcross, LENGTH - 1, center);
  if (section === 0) {
    // The landing pocket opens directly into the first room instead of
    // starting the squad behind its first cross-corridor wall.
    const middle = Math.floor(band / 2);
    route.push({ zone, axis: "h", x0: 22, x1: 45, y0: middle - 4, y1: middle + 3, width: 8, wallThickness: 1 });
  }
  const halls = [...mainHalls, ...sideHalls, ...route];
  const milestone = infiltrateMilestoneAt(section);
  if (milestone) halls.push({ zone, axis: "v", x0: 38, x1: 55,
    y0: 2, y1: band - 3, width: 18, wallThickness: 2, gate: true });
  const layout = { seed: localSeed, rooms, corridors: halls };
  const air = new Uint8Array(LENGTH * band);
  const passage = new Uint8Array(air.length);
  const through = new Uint8Array(air.length);
  const rectangles = rooms.map((r) => ({ x0: r.x, y0: r.y, x1: r.x + r.size - 1, y1: r.y + r.size - 1, wallThickness: r.wallThickness }));
  for (const f of [...rectangles, ...halls]) {
    const t = f.wallThickness;
    paintWallRect(world, f.x0 - t, f.y0 - t, f.x1 + t, f.y1 + t, (zone + 1) as 1 | 2 | 3);
  }
  for (const f of [...rectangles, ...halls]) {
    clearWallRect(world, f.x0, f.y0, f.x1, f.y1);
    paintRect(world, f.x0, f.y0, f.x1, f.y1, (i) => { air[i] = 1; });
  }
  for (const f of [...mainHalls, ...route, rectangles[main * 2], rectangles[main * 2 + 1]]) {
    paintRect(world, f.x0, f.y0, f.x1, f.y1, (i) => { passage[i] = 1; });
  }
  for (const f of route) paintRect(world, f.x0, f.y0, f.x1, f.y1, (i) => { through[i] = 1; });
  decorateLab(world, layout, true);
  for (let y = 0; y < band; y++) for (let x = 0; x < LENGTH; x++) {
    const i = y * LENGTH + x;
    const landing = section === 0 && x >= 16 && x < 28 && Math.abs(y - band / 2) < band * 0.42;
    const vault = !!milestone && x >= 38 && x <= 55 && y >= 2 && y < band - 2;
    if (landing || vault) {
      passage[i] = air[i] = 1;
      world.wall[i] = 0;
      world.decor[i] = vault && (y % 4 === 0 || x % 4 === 0) ? DECOR.cleanSeam : DECOR.floor;
    }
    if (passage[i] && (world.mat[i] === MAT.door || landing || vault || through[i])) {
      world.mat[i] = MAT.none;
      world.doorId[i] = 0;
    }
    if (passage[i]) world.wall[i] = 0;
    world.health[i] = air[i] && world.wall[i] === 0 && world.mat[i] === MAT.none ? 0 : 1;
  }
  // Restore a physical vault fixture after clearing incidental decor.
  if (milestone) {
    const y = Math.floor(band / 2);
    world.decor[y * LENGTH + 42] = DECOR.lightPanel;
  }
  placeLabEquipment(world, layout);
  // Leave a full-cell route as well as the room perimeter furniture. The
  // central rooms stay broad enough for the squad to sweep side to side.
  for (let i = 0; i < air.length; i++) {
    if (!passage[i]) continue;
    const x = i % LENGTH, y = Math.floor(i / LENGTH);
    if (through[i] || milestone && x >= 38 && x <= 55) world.setCell(x, y, 0, "set", true);
  }
  // Finish each section with the same doorway width and material on both edges.
  for (const x of [0, LENGTH - 1]) for (let y = 0; y < band; y++) {
    const i = y * LENGTH + x;
    world.health[i] = Math.abs(y - center) <= 1 ? 0 : 1;
    world.wall[i] = world.health[i] ? 1 : 0;
    world.mat[i] = MAT.none;
    world.doorId[i] = 0;
    world.decor[i] = world.health[i] ? DECOR.grimeWall : DECOR.floorLine;
  }
  return { world, passage, milestoneCross: Math.min(band - 4, Math.floor(band * 0.65)) };
}

/** Keep the original noise caves in damaged stretches, with intact seams. */
export function collapsedCell(distance: number, cross: number, strength: number, solid: boolean, seed: number): boolean {
  if (hash2(distance, cross, seed + 107) >= strength * (solid ? 0.92 : 0.29)) return solid;
  const noise = valueNoise(distance, cross, 11, seed) * 0.65 + valueNoise(distance, cross, 4, seed + 5) * 0.35;
  const chamber = valueNoise(distance, cross, 38, seed + 9) > 0.7 ? 0.16 : 0;
  return noise >= 0.4 + chamber;
}
