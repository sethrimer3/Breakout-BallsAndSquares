import { hash2, valueNoise } from "../core/math";
import { DECOR, decorateLab } from "./LabDetails";
import { placeLabEquipment } from "./LabEquipment";
import { CHAR_CELLS, placeHalls, type Blueprint } from "./labMap";
import { MAT, PixelWorld } from "./PixelWorld";
import { clearWallRect, paintWallRect, type LabCorridorSegment, type LabRoom } from "./WorldGenerator";
import {
  CHECKPOINT_DOOR, INFILTRATE_SECTION_CELLS as LENGTH, infiltrateCheckpointAt, infiltrateMilestoneAt,
} from "./InfiltrateMilestones";

/** Floor plan families, picked per section. Vault sections stay offices. */
export type InfiltrateSectionKind = "offices" | "atrium" | "cells" | "checkpoint";

export function infiltrateSectionKind(section: number, seed: number): InfiltrateSectionKind {
  if (infiltrateCheckpointAt(section)) return "checkpoint";
  if (section === 0 || infiltrateMilestoneAt(section)) return "offices";
  const roll = hash2(section, 7, seed + 211);
  // Never two great halls in a row: the corridor reads as one empty room.
  if (roll < 0.3 && infiltrateSectionKind(section - 1, seed) !== "atrium") return "atrium";
  return roll < 0.58 ? "cells" : "offices";
}

/**
 * The access bulkhead: one keycard door the full width of the corridor and
 * CHECKPOINT_DOOR.layers cells deep, hazard stripes on the approach.
 */
function paintBulkhead(world: PixelWorld, passage: Uint8Array, tier: number, band: number): void {
  const { x0, layers } = CHECKPOINT_DOOR;
  const id = world.doors.length + 1;
  const cells: number[] = [];
  const mid = Math.floor(band / 2);
  for (let x = x0 - 2; x < x0 + layers; x++) for (let y = 0; y < band; y++) {
    const i = y * LENGTH + x;
    const door = x >= x0;
    world.wall[i] = 0;
    world.coreId[i] = 0;
    world.mat[i] = door ? MAT.door : MAT.none;
    world.doorId[i] = door ? id : 0;
    world.health[i] = door ? 1 : 0;
    passage[i] = door ? 0 : 1;
    for (let sy = 0; sy < 2; sy++) for (let sx = 0; sx < 2; sx++) {
      const sub = (y * 2 + sy) * world.subWidth + x * 2 + sx;
      world.subHealth[sub] = 0;
      world.subKind[sub] = 0;
    }
    if (!door) world.decor[i] = (x + y) % 4 < 2 ? DECOR.hazardYellow : DECOR.hazardBlack;
    else world.decor[i] = y === mid || y === mid - 1 ? DECOR.doorLight : y % 5 === 0 || x === x0 + (layers >> 1) ? DECOR.doorSeam : DECOR.door;
    if (door) cells.push(i);
  }
  world.doors.push({ id, tier, cells, open: false, x0, x1: x0 + layers - 1, y0: 0, y1: band - 1, access: true });
}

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
  const rows = lanes * span;
  const origin = { x0: 0, y0: Math.floor((band - rows * CHAR_CELLS) / 2) };
  const main = Math.floor((lanes - 1) / 2);
  const mainRow = main * span;
  const kind = infiltrateSectionKind(section, seed);
  const checkpoint = infiltrateCheckpointAt(section);
  const blueprint: Blueprint = { rooms: [], halls: [] };
  const mandatory: Blueprint = { rooms: blueprint.rooms, halls: [] };
  const lines = Array.from({ length: rows }, () => ".........");
  // Fix the seam stubs to the same line across sections. The other openings
  // use the normal Escape face alignment and bends.
  lines[mainRow] = "=.......=";
  const zone = Math.min(2, Math.floor(section * LENGTH / 170 / 2)) as LabRoom["zone"];
  const addRoom = (col: number, row: number, size: number, roomKind: LabRoom["kind"] = "room"): number => {
    blueprint.rooms.push({ col, row, span: size, group: blueprint.rooms.length, kind: roomKind });
    return blueprint.rooms.length - 1;
  };
  let entranceIndex = -1, exitIndex = -1;
  if (kind === "atrium") {
    // One great hall across most of the corridor, closets in the rows it leaves.
    const big = Math.min(rows, 5);
    const top = Math.max(0, Math.min(rows - big, mainRow - Math.floor((big - 1) / 2)));
    const col = Math.floor((9 - big) / 2);
    entranceIndex = exitIndex = addRoom(col, top, big, big >= 4 && hash2(section, 3, seed) < 0.45 ? "tanks" : "room");
    mandatory.halls.push({ axis: "h", line: mainRow, from: 0, to: col }, { axis: "h", line: mainRow, from: col + big - 1, to: 8 });
    for (let row = 0; row < rows; row++) {
      if (row >= top && row < top + big) continue;
      const edge = row < top ? top : top + big - 1;
      if (Math.abs(row - edge) !== 1) continue;
      for (let c = col; c < col + big; c += 2) {
        if (hash2(section, row * 9 + c, seed + 17) < 0.3) continue;
        addRoom(c, row, 1);
        blueprint.halls.push({ axis: "v", line: c, from: Math.min(row, edge), to: Math.max(row, edge) });
      }
    }
  } else if (kind === "cells") {
    // A cell block: corridors every third row, single cells opening off them.
    const corridors: number[] = [];
    for (let row = mainRow % 3; row < rows; row += 3) corridors.push(row);
    const shift = hash2(section, 5, seed) < 0.5 ? 0 : 1;
    for (const row of corridors) {
      if (row === mainRow) mandatory.halls.push({ axis: "h", line: row, from: 0, to: 8 });
      else {
        blueprint.halls.push({ axis: "h", line: row, from: 1, to: 7 });
        blueprint.halls.push({ axis: "v", line: 4, from: Math.min(row, mainRow), to: Math.max(row, mainRow) });
      }
    }
    for (let row = 0; row < rows; row++) {
      if (corridors.includes(row)) continue;
      const hall = corridors.find((r) => Math.abs(r - row) === 1);
      if (hall === undefined) continue;
      for (let c = 1 + shift; c <= 7; c += 2) {
        if (c === 4 || hash2(section, row * 9 + c, seed + 23) < 0.15) continue;
        addRoom(c, row, 1);
        blueprint.halls.push({ axis: "v", line: c, from: Math.min(row, hall), to: Math.max(row, hall) });
      }
    }
  } else {
    // Offices: two rooms per lane. A checkpoint keeps only the first, so the
    // bulkhead and keycard vault have the back half of the section.
    const ports: number[][] = [];
    for (let lane = 0; lane < lanes; lane++) {
      const row = lane * span;
      const first = 1 + Math.floor(hash2(section, lane + 2, seed) * 2);
      const second = 5 + Math.floor(hash2(section, lane + 19, seed) * 2);
      ports.push(checkpoint ? [first] : [first, second]);
      for (const col of ports[lane]) {
        addRoom(col, row, span, (section + lane + col) % 3 === 0 && span === 2 ? "tanks" : "room");
      }
      if (lane === main) {
        entranceIndex = blueprint.rooms.length - ports[lane].length;
        exitIndex = blueprint.rooms.length - 1;
        if (checkpoint) {
          mandatory.halls.push({ axis: "h", line: row, from: 0, to: first },
            { axis: "h", line: row, from: first + span - 1, to: 8 });
        } else {
          mandatory.halls.push({ axis: "h", line: row, from: 0, to: first },
            { axis: "h", line: row, from: first + span - 1, to: second },
            { axis: "h", line: row, from: second + span - 1, to: 8 });
        }
      } else if (!checkpoint) blueprint.halls.push({ axis: "h", line: row, from: first + span - 1, to: second });
    }
    for (let lane = 1; lane < lanes; lane++) {
      for (let bank = 0; bank < ports[lane].length; bank++) {
        const line = Math.max(ports[lane - 1][bank], ports[lane][bank]);
        blueprint.halls.push({ axis: "v", line, from: lane * span - 1, to: lane * span });
      }
    }
  }
  const rooms: LabRoom[] = blueprint.rooms.map((r, id) => ({
    // Single-character cells and closets fill more of their character.
    id, group: r.group, zone, kind: r.kind, size: r.span * CHAR_CELLS - (r.span === 1 ? 2 : 4),
    x: r.col * CHAR_CELLS + (r.span === 1 ? 1 : 2), y: origin.y0 + r.row * CHAR_CELLS + (r.span === 1 ? 1 : 2),
    wallThickness: 1 + Math.floor(hash2(section, id + 59, seed) * 2),
  }));
  const mainHalls = placeHalls(origin, mandatory, rooms, lines, localSeed);
  const sideHalls = placeHalls(origin, blueprint, rooms, lines, localSeed);
  const center = origin.y0 + mainRow * CHAR_CELLS + 3;
  const route: LabCorridorSegment[] = [];
  const link = (a: number, c: number, b: number, d: number) => {
    const bend = (a + b) >> 1;
    route.push(
      { zone, axis: "h", x0: a, x1: bend + 1, y0: c - 1, y1: c + 1, width: 3, wallThickness: 1 },
      { zone, axis: "v", x0: bend - 1, x1: bend + 1, y0: Math.min(c, d) - 1, y1: Math.max(c, d) + 1, width: 3, wallThickness: 1 },
      { zone, axis: "h", x0: bend - 1, x1: b, y0: d - 1, y1: d + 1, width: 3, wallThickness: 1 },
    );
  };
  const entranceRoom = rooms[entranceIndex], exitRoom = rooms[exitIndex];
  if (entranceRoom && exitRoom) {
    const entryAcross = entranceRoom.y + Math.floor(entranceRoom.size / 2);
    const exitAcross = exitRoom.y + Math.floor(exitRoom.size / 2) + (section % 2 && span === 2 && exitRoom !== entranceRoom ? 1 : 0);
    const entry = entranceRoom.x + Math.floor(entranceRoom.size / 2);
    const exit = exitRoom.x + Math.floor(exitRoom.size / 2);
    link(0, center, entry, entryAcross);
    if (exitRoom !== entranceRoom) link(entry, entryAcross, exit, exitAcross);
    link(exit, exitAcross, LENGTH - 1, center);
  } else link(0, center, LENGTH - 1, center);
  if (section === 0) {
    // The landing pocket opens directly into the first room instead of
    // starting the squad behind its first cross-corridor wall.
    const middle = Math.floor(band / 2);
    route.push({ zone, axis: "h", x0: 22, x1: 45, y0: middle - 4, y1: middle + 3, width: 8, wallThickness: 1 });
  }
  const halls = [...mainHalls, ...sideHalls, ...route];
  const milestone = infiltrateMilestoneAt(section);
  // A checkpoint vault starts right behind its bulkhead.
  const vaultX0 = checkpoint ? CHECKPOINT_DOOR.x0 + CHECKPOINT_DOOR.layers : 38;
  if (milestone) halls.push({ zone, axis: "v", x0: vaultX0, x1: 55,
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
  for (const f of [...mainHalls, ...route, ...[entranceIndex, exitIndex].filter((k) => k >= 0).map((k) => rectangles[k])]) {
    paintRect(world, f.x0, f.y0, f.x1, f.y1, (i) => { passage[i] = 1; });
  }
  for (const f of route) paintRect(world, f.x0, f.y0, f.x1, f.y1, (i) => { through[i] = 1; });
  decorateLab(world, layout, true);
  for (let y = 0; y < band; y++) for (let x = 0; x < LENGTH; x++) {
    const i = y * LENGTH + x;
    const landing = section === 0 && x >= 16 && x < 28 && Math.abs(y - band / 2) < band * 0.42;
    const vault = !!milestone && x >= vaultX0 && x <= 55 && y >= 2 && y < band - 2;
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
    if (through[i] || milestone && x >= vaultX0 && x <= 55) world.setCell(x, y, 0, "set", true);
  }
  if (checkpoint) paintBulkhead(world, passage, checkpoint.tier, band);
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
