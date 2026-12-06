import { FACILITY } from "../config";
import { hash2 } from "../core/math";
import type { LabCorridorSegment, LabLayout, LabRoom } from "./WorldGenerator";
import { FOREST_BLUEPRINT } from "./late/forest";
import { CITY_BLUEPRINT } from "./late/city";
import { MOTHERSHIP_BLUEPRINT } from "./late/mothership";

/**
 * The hand-made research lab: fixed blueprints shared by every run, one per
 * world (zone). Zone 1 is the lab itself; a huge tier 4 gate on its east side
 * leads into zone 2, where the Blight has begun turning the lab into something
 * alien; onward lie the forest, fallen city and mothership campaign worlds.
 *
 * Each world is a grid of sectors, named like a chess board: columns A.. left
 * to right, rows 1.. top to bottom. Each sector is drawn below as SECTOR_CHARS
 * × SECTOR_CHARS characters, and each character covers CHAR_CELLS × CHAR_CELLS
 * cells of the world. Edit the pictures to change the lab.
 *
 * Legend:
 *   .  solid rock / fill
 *   R  room              (zone 1: a filled square block of 2×2 .. 5×5 characters;
 *                         alien worlds: any shape at least 2 characters thick)
 *   G  overrun room      (same, swallowed by Blight around a Blight Core)
 *   T  specimen room     (same, with glass tanks holding small generators)
 *   -  hallway running east-west
 *   |  hallway running north-south
 *   +  hallway junction (joins every neighbor)
 *
 * Rooms must not touch each other orthogonally, or they would read as one
 * room. A hallway joins a room it points into. Difficulty rises with distance
 * from the world's starting sector (see `sectorZone`).
 */
export const LAB_BLUEPRINT: readonly string[] = [
  "...............................................................",  // 1
  ".RRR....+-+-+..RRR.......GG...GG....+-+-+..+-+-+....+TT....GG..",
  ".RRR....|...|..RRR.......GG...GG....|...|..|...|....|TT....GG..",
  ".RRR----+...+--RRR-+....++-----+----+...+..+...+--GGG------+...",
  "...|TT..|...|....|TT....|TT....RR...|...|..|...|..GGG.....TT...",
  "...+TT..+-+-+....|TT....|TT....RR...+-+-+..+-+-+..GGG.....TT...",
  "...|.............|......|.............|......|.............|...",
  "...|.............|......|.............|......|.............|...",  // 2
  "...|RR....+RR..RR+......|RR...TTTT....+RR..RRR....+-+-+..GGG...",
  "...|RR....|RR..RR|......|RR...TTTT....|RR..RRR....|...|..GGG...",
  ".GGG-+----+......GGG--+-+-+...TTTT--GGG----RRR....+...+--GGG...",
  ".GGG....TT|......GGG..RR......TTTT..GGG......|RR..|...|....|RR.",
  ".GGG....TT+......GGG..RR............GGG......+RR..+-+-+....+RR.",
  "...|......|......|....................|.............|......|...",
  "...|......|......|....................|.............|......|...",  // 3
  "..RR......|......|....GG........RR....+TT...........|......|...",
  "..RR....GGGG.....|....GG........RR....|TT...GGGG....|RR..TTTT..",
  "...+....GGGG-----+-----++----GGG-+..GGG-----GGGG--RR+RR..TTTT..",
  "...TT...GGGG.....|....RR.....GGG....GGG.....GGGG..RR.....TTTT..",
  "...TT...GGGG.....|....RR.....GGG....GGG.....GGGG.........TTTT..",
  "...|.............|.............|......|....................|...",
  "...|.............|.............|......|....................|...",  // 4
  ".GG+....RR+......|....RR.......|RR....|......+GG..GG.......|...",
  ".GG|....RR|....GGGG...RR.......|RR..RR|......|GG..GG.......|...",
  "...+------+....GGGG...+-+-+--+-+-+--RR+TT----+.....++------+...",
  "...|RR....|RR..GGGG.....|TT..RR.......|TT..RR|....TT|......|...",
  "...+RR....+RR..GGGG.....|TT..RR.......|....RR+....TT|......|...",
  "..........|......|......|.............|.............|......|...",
  "..........|......|......|.............|.............|......|...",  // 5
  ".RRR......|......+TT..RRR...........RR+.............|.....GGGG.",
  ".RRR....GGGG.....|TT..RRR.....RRR...RR|.............|.....GGGG.",
  ".RRR-+--GGGG---RRR----RRR-+---RRR-----RRR----+------+-----GGGG-",
  "...|TT..GGGG...RRR......|RR...RRR.....RRR....|............GGGG.",
  "...|TT..GGGG...RRR......|RR...........RRR....|.............|...",
  "...|.............|......|.............|......|.............|...",
  "...|.............|......|.............|......|.............|...",  // 6
  "...|GG..GGGG...RRR......|.............GG....RR....RR.RR....|...",
  "...|GG..GGGG...RRR....RR|.......RR....GG....RR....RR+RR....|...",
  ".+-+-+--GGGG...RRR....RR+TT--RR+RR....+......+......+------+...",
  ".RR|....GGGG.....|RR.....TT..RR|.....RR......TT.....|..........",
  ".RR|......|......+RR...........|.....RR......TT.....|..........",
  "...|......|......|.............|......|......|......|..........",
  "...|......|......|.............|......|......|......|..........",  // 7
  "...|......|....+-+-+..+-+-+....|......|RR..TT+......+RR........",
  "...|....TTTT...|...|..|...|....|......|RR..TT|......|RR..RR....",
  "...+....TTTT---+...+--+...+....+----RRR-+----GGG--GGG----RR+TT.",
  "...|....TTTT...|...|..|...|....|....RRR......GGG..GGG......|TT.",
  "...|....TTTT...+-+-+..+-+-+....|....RRR......GGG..GGG......|...",
  "...|.............|.............|.............|......|......|...",
  "...|.............|.............|.............|......|......|...",  // 8
  "...|....RR.....GG|....+-+-+....|...........RRR....GG|....+-+-+.",
  "...|....RR.....GG|....|...|....|.....GGGG..RRR....GG|....|...|.",
  "...+-----++.....++----+...+----+.....GGGG..RRR-+..+-+-+..+...+.",
  "...|....RR|....TT|....|...|....|.....GGGG....|TT....|RR..|...|.",
  "...|....RR|....TT|....+-+-+....|.....GGGG....|TT....|RR..+-+-+.",
  "...|......|......|.............|......|......|......|......|...",
  "...|......|......|.............|......|......|......|......|...",  // 9
  ".GG|TT..+-+-+....|....GG.....TT|......|......|......|....+-+-+.",
  ".GG+TT..|...|..RR|....GG.....TT|......|......|....GG|....|...|.",
  "...+----+...+--RR+TT---++....+-GGG----+......+----GG+TT--+...+.",
  "........|...|.....TT..RR.......GGG...................TT..|...|.",
  "........+-+-+.........RR.......GGG.......................+-+-+.",
  "...............................................................",
];

/**
 * Zone 2: the lab after the Blight began to remake it. Rooms here are odd,
 * lumpy shapes (any shape at least two characters thick), most walls are
 * crusted with Blight, and Blight flower turrets are common. The squad enters
 * from the gate in the middle of the west side (A6); the gate to zone 3 is in
 * the middle of the east side (K6).
 */
export const ZONE2_BLUEPRINT: readonly string[] = [
  ".............................................................................",  // 1
  "....TT..TT............RR.RR.........GG............RRRR...GG.......GG....GGG..",
  "....TT..TTT...........RR.RR.........GG......RRR...RRRR...GGG.....GGGG..GGGGG.",
  ".TTTTT---TTT-----+----RRRRR----+----GGGGG---RRR-----RR----GGGG--GGGGG--GGGGG.",
  ".TTTTT....TTT....|....RRRRR....|....GGGGG...RRR.....RR.....GGG..GGGG...GGGGG.",
  "...|.......TT....|.............|......|......|......RR.....|.....GG.....GGG..",
  "...|.............|.............|......|......|......|......|.............|...",
  "...|.............|.............|......|......|......|......|.............|...",  // 2
  "...|.............|....GGGG....TTT....RRRR..RRRR.....|.....RR.......GG....|GG.",
  ".GGGGG...RRRR..GGGGG..GGGGG..TTTTT...RRRR..RRRR...RRRRR..RRRR.....GGG...GGGG.",
  ".GGGGG---RRRR--GGGGG-----GG--TT+TT---RR....RRRR...RRRRR..RRRRR---GGG....GGGG.",
  ".GG|GG...RRRR.....GG..GGGGG..TT|TT...RRRR..RRRR...RR|.....RRRR..GGG......|GG.",
  ".GG|GG...RRRR.....GG..GGGG...TT|TT...RRRR....|....RR|......RR...GG|......|GG.",
  "...|......|....................|.............|......|.............|......|...",
  "...|......|....................|.............|......|.............|......|...",  // 3
  "..RRRR...RRRR...RRRR...GGG....RR.....RR.....RRR.....|....RR.......|......|RR.",
  "..RRRR...RRRR...RRRR..GGGGG...RR....RRRR...RRRRR...RRR...RRR....RRRRR....|RR.",
  "..RR-----RRRR...RRRR--GGGGG---RR....RRRRR--RR+RR...RRR----RRRR--RRRRR--RRRRR.",
  "..RRRR...RRRR...RRRR..GGGGG...RRRR...RRRR..RR|RR...RRR.....RRR..RR|RR..RRRRR.",
  "..RRRR...........|.....GGG....RRRR....RR...RR|RR....|......|....RR|RR....|...",
  "...|.............|......|......|.............|......|......|......|......|...",
  "...|.............|......|......|.............|......|......|......|......|...",  // 4
  "..RR...........RR|......|....RR|....GG.GG..RR|......|....GG|......|.....TT...",
  "..RR.....RRR...RRRR....RRR...RRR....GG.GG..RRR......|....GG|......|....TTTT..",
  "..RR.....RRR---RRRR....RRR----RRR...GGGGG---RRR.....|....GGGGG----+....TTTTT.",
  "..RRRR...RRR...RR|.....RRR.....RR...GGGGG....RR.....|....GGGGG..........TTTT.",
  "..RRRR....|....RR|......|......RR.....|......RR.....|......|.............TT..",
  "...|......|......|......|......|......|.............|......|.............|...",
  "...|......|......|......|......|......|.............|......|.............|...",  // 5
  ".GG|......|.....RRR.....|....TTTTT...GG.............|....GG|......GG.....|...",
  ".GGG.....GGG...RRRRR....|....TTTTT...GG....RRRR.....|....GGG.....GGGG...RRR..",
  "..GGGG---GGG...RRRRR----+-----TT-----GGG---RRRR-----+-----GGG...GGGGG---RRR..",
  "...GGG...GGG...RRRRR..........TT......GGG..RRRR.....|......GGG..GGGG....RRR..",
  "...|............RRR............|......|GG..RRRR.....|......|GG...GG......|...",
  "...|.............|.............|......|......|......|......|......|......|...",
  "...|.............|.............|......|......|......|......|......|......|...",  // 6
  "...|.............|RR....GG.....|....GGGGG....|......|......RR....TTT....GGG..",
  "..RRR............RRR...GGGG...GGGG..GGGGG..RRRRR....|......RR...TTTTT..GGGGG.",
  "--RRR.....|.....RRR---GGGGG...GGGG....GG---RRRRR....+------RR---TTTTT..GGGGG-",
  "..RRR.....|....RRR....GGGG....GGGG....GG......RR....|....RRRR...TTTTT..GGGGG.",
  "...|......|....RR......GG.....GGGG....|.......RR....|....RRRR....TTT....GGG..",
  "...|......|.............|......|......|.............|......|.............|...",
  "...|......|.............|......|......|.............|......|.............|...",  // 7
  "...|......|RR..GGGG.....|......|GG...RRR...GGGG...TTTT.....|.......RR....|...",
  ".RRRRR....RRR..GGGGG..RRR.....GGGG..RRRRR..GGGG...TTTTT..RRRRR.....RR...RRR..",
  ".RRRRR---RRR------GG..RRRR----GGGG--RRRRR--GGGG.....+TT--RRRRR...RRRR...RRR..",
  "...|RR...RR....GGGGG....RRR....|GG..RRRRR..GGGG...TTTTT..RR|RR...RRRR...RRR..",
  "...|RR...RR....GGGG.....|RR....|GG...RRR.....|....TTTT...RR|RR....|RR....|...",
  "...|....................|......|......|......|.............|......|......|...",
  "...|....................|......|......|......|.............|......|......|...",  // 8
  "..RRRR...RRRR...RRR....RRR.....|RR...RRRR..RRRR....TTTT...TTTT....|......GG..",
  "..RRRR...RRRR..RRRRR..RRRRR....RRR...RRRR..RRRR....TTTT...TTTT...GGG....GGGG.",
  "..RRRR---RR----RRRRR--RR+RR..RRRR....RR----RRRR----TTTT---TT.....GGG...GGGGG.",
  "..RRRR...RRRR..RRRRR..RR.RR..RRR.....RR....RRRR....TTTT...TTTT...GGG...GGGG..",
  "...|.....RRRR...RRR...RR.RR..........RR......|......|.....TTTT....|.....GG...",
  "...|......|...........................|......|......|.............|......|...",
  "...|......|...........................|......|......|.............|......|...",  // 9
  "...GG...GG|GG..TT.....RRRRR..RR.....RRRR.....|RR..RRRR.....GG...GG|.....GG...",
  "..GGGG..GG|GG..TTT....RRRRR..RRRR...RRRRR...RRRR..RRRR.....GG...GGGG....GG...",
  ".GGGGG..GG+GG---TTT----RR----RRRR-----+RR---RRRR----RR.....GG---GGGG....GGG..",
  ".GGGG...GGGGG....TT....RR....RR|....RRRRR.....RR..RRRR...GGGG...GG.......GGG.",
  "..GG.....GGG.....TT..........RR|....RRRR......RR..RRRR...GGGG...GG.......|GG.",
  "...|...........................|....................|......|.............|...",
  "...|...........................|....................|......|.............|...",  // 10
  "..GG.......GG...RR....RR......RRR...RRRRR..TTTT.....|....RR|.....RR.....RR...",
  "..GG......GGG..RRRR...RRR....RRRRR..RRRRR..TTTT...RRRRR..RRR.....RR....RRRR..",
  "..GG-----GGG---RRRRR---RRRR--RRRRR----RR---TTTT---RRRRR...RRR----RR....RRRRR.",
  "..GGGG..GGG.....RRRR....RRR..RRRRR....RR...TTTT...RR.RR....RRR...RRRR...RRRR.",
  "..GGGG..GG|......RR...........RRR.................RR.RR....|RR...RRRR....RR..",
  "...|......|................................................|......|......|...",
  "...|......|................................................|......|......|...",  // 11
  ".RRRR....TT.....RR....RR.RR..........TTTT...RR.....GGGG....|.....GGGG....|...",
  ".RRRR...TTTT....RR....RR.RR.........TTTTT..RRRR...GGGGG...RRRR...GGGG....TT..",
  ".RRRR---TTTTT---RR----RRRRR---------TT-----RRRRR--GG------RRRR...GG------TT..",
  ".RRRR....TTTT...RRRR..RRRRR.........TTTTT...RRRR..GGGGG...RRRR...GGGG..TTTTT.",
  "..........TT....RRRR.................TTTT....RR....GGGG...RRRR...GGGG..TTTTT.",
  ".............................................................................",
];

/**
 * World 3: 13 × 13 forest clearing lattice, entered from A7 on the west.
 */
export const ZONE3_BLUEPRINT: readonly string[] = FOREST_BLUEPRINT;

/** Empty, linked placeholder rooms: one room per sector, no encounter content. */
export function frameworkBlueprint(columns: number, rows: number): string[] {
  const w = columns * 7, h = rows * 7;
  return Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => {
    const cx = x % 7, cy = y % 7;
    if (cx >= 2 && cx <= 4 && cy >= 2 && cy <= 4) return "R";
    if (cy === 3) return "-";
    if (cx === 3) return "|";
    return ".";
  }).join(""));
}

export const SECTOR_CHARS = 7;
export const CHAR_CELLS = 7;
/** Edge length of one sector, in cells. */
export const SECTOR_CELLS = SECTOR_CHARS * CHAR_CELLS;
/** Seed for everything about zone 1 that should look the same every run. */
export const LAB_SEED = 0x1ab5eed;

/** A world gate: a huge locked door in the middle of one side of a world's lab. */
export interface GateDef {
  /** Boundary occupied by the gate; either orientation may be an arrival or exit. */
  side: "east" | "west" | "north" | "south";
  /** Sector row (0-based) whose middle character row the gate sits on. */
  row: number;
  /** Sector column for a north/south gate. */
  col?: number;
  /** Keycard tier that opens it. */
  tier: number;
  /** World the gate leads to, or 0 for a sealed arrival gate that never opens. */
  to: number;
}

/** A placeholder for a special upgrade Seth will define later. */
export interface UpgradeSpotDef {
  id: string;
  /** Blueprint character (must be part of a room). */
  col: number;
  row: number;
}

export interface LabWorldDef {
  /** 1-based world number; each world can contain one or more numbered zones. */
  id: number;
  name: string;
  blueprint: readonly string[];
  /** Sector columns (also rows for square worlds). */
  sectors: number;
  /** Rows when the world is rectangular; otherwise equal to sectors (columns). */
  rows?: number;
  /** Later campaign layout family: omits lab machinery and cellular Blight growth. */
  framework?: boolean;
  environment?: "forest" | "city" | "mothership";
  /** Reserved region in sector coordinates, inclusive. */
  facility?: { name: string; col0: number; row0: number; col1: number; row1: number; security: string };
  teleporter?: { sector: number; to: number };

  /** Sector the squad starts in; tiers rise with distance from it. */
  start: number;
  /** Tier of the world's first band minus one: zone 1 has tiers 1-3, zone 2 tiers 4-6. */
  tierBase: number;
  /** Sector distance (Chebyshev, from `start`) where the 2nd and 3rd tier bands begin. */
  bands: readonly [number, number];
  /** Rooms may be any shape at least two characters thick (see `parseBlueprint`). */
  freeform: boolean;
  /** Blight has remade this world: crusted walls, lumpy rooms, many flower turrets. */
  alien: boolean;
  seed: number;
  gates: readonly GateDef[];
  upgrades: readonly UpgradeSpotDef[];
}

export const LAB_WORLDS: Readonly<Record<number, LabWorldDef>> = {
  1: {
    id: 1,
    name: "RESEARCH LAB",
    blueprint: LAB_BLUEPRINT,
    sectors: 9,
    start: 0,
    tierBase: 0,
    bands: [3, 6],
    freeform: false,
    alien: false,
    seed: LAB_SEED,
    gates: [{ side: "east", row: 4, tier: 4, to: 2 }],
    upgrades: [
      { id: "z1-special-1", col: 22, row: 18 },
      { id: "z1-special-2", col: 30, row: 30 },
      { id: "z1-special-3", col: 43, row: 8 },
      { id: "z1-special-4", col: 8, row: 50 },
      { id: "z1-core-flashlight", col: 4, row: 8 },
      { id: "z1-core-cartography", col: 8, row: 11 },
      { id: "z1-core-map", col: 11, row: 9 },
      { id: "z1-core-air", col: 16, row: 2 },
      { id: "z1-core-resources", col: 16, row: 9 },
      { id: "z1-core-soldier-1", col: 18, row: 30 },
      { id: "z1-core-primary", col: 25, row: 2 },
      { id: "z1-core-blight", col: 30, row: 9 },
      { id: "z1-core-keycard-t2", col: 8, row: 16 },
      { id: "z1-core-formations", col: 44, row: 16 },
      { id: "z1-core-keycard-t3", col: 39, row: 32 },
      { id: "z1-core-soldier-2", col: 53, row: 16 },
      { id: "z1-core-keycard-t4", col: 1, row: 57 },
    ],
  },
  2: {
    id: 2,
    name: "BLIGHTED WARDS",
    blueprint: ZONE2_BLUEPRINT,
    sectors: 11,
    start: 55,
    tierBase: 3,
    bands: [4, 7],
    freeform: true,
    alien: true,
    seed: 0x2b11e7,
    gates: [
      { side: "west", row: 5, tier: 4, to: 0 },
      { side: "east", row: 5, tier: 6, to: 3 },
    ],
    upgrades: [
      { id: "z2-special-1", col: 16, row: 15 },
      { id: "z2-special-2", col: 43, row: 22 },
      { id: "z2-special-3", col: 36, row: 64 },
      { id: "z2-special-4", col: 72, row: 30 },
      { id: "z2-core-secondary", col: 9, row: 30 },
      { id: "z2-secondary-grenade", col: 16, row: 30 },
      { id: "z2-secondary-turret", col: 10, row: 44 },
      { id: "z2-core-soldier-3", col: 2, row: 22 },
      { id: "z2-core-soldier-4", col: 22, row: 1 },
      { id: "z2-core-soldier-5", col: 50, row: 9 },
      { id: "z2-core-keycard-t6", col: 65, row: 37 },
    ],
  },
  3: {
    id: 3, name: "CANOPY FOREST", blueprint: FOREST_BLUEPRINT,
    sectors: 13, start: 78, tierBase: 6, bands: [5, 9], freeform: true, alien: false,
    framework: true, environment: "forest", seed: 0x3c0de3,
    gates: [{ side: "west", row: 6, tier: 6, to: 0 }, { side: "south", row: 12, col: 11, tier: 9, to: 4 }],
    upgrades: [],
  },
  4: {
    id: 4, name: "FALLEN CITY", blueprint: CITY_BLUEPRINT,
    sectors: 7, start: 3, tierBase: 9, bands: [99, 99], freeform: true, alien: false,
    framework: true, environment: "city", seed: 0x4c1710,
    gates: [{ side: "north", row: 0, col: 3, tier: 9, to: 0 }], upgrades: [],
    facility: { name: "AEROSPACE FACILITY", col0: 2, row0: 2, col1: 4, row1: 4,
      security: "Extreme entry difficulty: Blight-hacked turrets and security systems with active crossfire and mines." },
    teleporter: { sector: 24, to: 5 },
  },
  5: {
    id: 5, name: "BLIGHT MOTHERSHIP", blueprint: MOTHERSHIP_BLUEPRINT,
    sectors: 3, rows: 7, start: 19, tierBase: 10, bands: [99, 99], freeform: true, alien: false,
    framework: true, environment: "mothership", seed: 0x5b1197, gates: [], upgrades: [],
    facility: {
      name: "MOTHERSHIP COMMAND SANCTUM",
      col0: 1, row0: 1, col1: 1, row1: 1,
      security: "Final Blight Boss Chamber: Leviathan Core protected by armored blast bulkheads.",
    },
  },
};

/** Number of lab worlds that exist. */
export const LAB_WORLD_COUNT = 5;
export const worldRows = (def: LabWorldDef): number => def.rows ?? def.sectors;
export const sectorCount = (def: LabWorldDef): number => def.sectors * worldRows(def);
export const worldZoneLabel = (def: LabWorldDef): string => def.id <= 3 ? `ZONES ${def.tierBase + 1}–${def.tierBase + 3}` : `ZONE ${def.tierBase + 1}`;

/** The world definition for `id`, falling back to zone 1. */
export function labWorld(id: number): LabWorldDef {
  return LAB_WORLDS[id] ?? LAB_WORLDS[1];
}

/** Cells beyond a gate's door: the passage the squad walks into to travel on. */
export const GATE_POCKET = 8;
/** Thickness of a gate's door, in cells. */
export const GATE_THICKNESS = 4;
/** Half the height of a gate's opening (cells above and below its middle row). */
export const GATE_HALF = 5;

export type RoomKind = "room" | "overrun" | "tanks" | "blighted";

/** A room as drawn in the blueprint, in character units. */
export interface BlueprintRoom {
  col: number;
  row: number;
  /** Edge length in characters. */
  span: number;
  kind: RoomKind;
  /** Freeform rooms are unions of overlapping squares; squares of one room share a group. */
  group: number;
}

/** A straight hallway run between two character centers. */
export interface BlueprintHall {
  axis: "h" | "v";
  /** Fixed coordinate (row for "h", column for "v"). */
  line: number;
  from: number;
  to: number;
}

export interface Blueprint {
  rooms: BlueprintRoom[];
  halls: BlueprintHall[];
}

const ROOM_CHARS = "RGT";
const LATE_ROOM_CHARS = "RGT#sbtmgXP$";

export type LateMarkerKind = "soldier" | "brute" | "turret" | "trap" | "grove" | "boss" | "teleporter" | "special";

export interface LateMarker {
  kind: LateMarkerKind;
  col: number;
  row: number;
  sector: number;
  ordinal: number;
}

const LATE_MARKER_KINDS: Readonly<Record<string, LateMarkerKind>> = {
  s: "soldier",
  b: "brute",
  t: "turret",
  m: "trap",
  g: "grove",
  X: "boss",
  P: "teleporter",
  $: "special",
};

/** Parse encounter, teleporter and special-upgrade markers from a late blueprint in reading order. */
export function parseLateMarkers(lines: readonly string[]): LateMarker[] {
  const cols = lines[0]?.length ?? 0;
  const sectorCols = Math.floor(cols / SECTOR_CHARS);
  const counts = new Map<string, number>();
  const markers: LateMarker[] = [];
  for (let row = 0; row < lines.length; row++) {
    const line = lines[row];
    for (let col = 0; col < line.length; col++) {
      const kind = LATE_MARKER_KINDS[line[col]];
      if (!kind) continue;
      const sector = Math.floor(row / SECTOR_CHARS) * sectorCols + Math.floor(col / SECTOR_CHARS);
      const key = `${sector}:${kind}`;
      const ordinal = counts.get(key) ?? 0;
      counts.set(key, ordinal + 1);
      markers.push({ kind, col, row, sector, ordinal });
    }
  }
  return markers;
}

function isRoomChar(ch: string, late = false): boolean {
  return (late ? LATE_ROOM_CHARS : ROOM_CHARS).includes(ch);
}

/** Can `ch` join its east/west (`h`) or north/south (`v`) neighbor? */
function joins(ch: string, axis: "h" | "v", late = false): boolean {
  if (ch === "+" || (late && ch === "=") || isRoomChar(ch, late)) return true;
  return axis === "h" ? ch === "-" : ch === "|";
}

/**
 * Parse a blueprint into rooms and straight hallway runs. Without `freeform`,
 * throws on a room that is not a filled square, so a typo in the picture
 * fails loudly. With `freeform`, a room may be any shape whose every character
 * lies in a 2×2 block of the room; it becomes the overlapping squares that
 * cover it, and only the biggest square carries the room's core or tanks.
 */
export function parseBlueprint(lines: readonly string[] = LAB_BLUEPRINT, freeform = false, late = false): Blueprint {
  const n = lines[0]?.length ?? 0;
  const rows = lines.length;
  const at = (c: number, r: number): string => (r >= 0 && r < rows && c >= 0 && c < lines[r].length ? lines[r][c] : ".");
  for (const l of lines) if (l.length !== n) throw new Error(`Blueprint must be rectangular: a row has ${l.length} chars, expected ${n}`);

  const rooms: BlueprintRoom[] = [];
  const seen = new Uint8Array(n * rows);
  let group = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < n; c++) {
      if (!isRoomChar(at(c, r), late) || seen[r * n + c]) continue;
      // Flood the room so a non-square block is caught.
      const stack = [[c, r]];
      const cells: number[][] = [];
      seen[r * n + c] = 1;
      let c0 = c, c1 = c, r0 = r, r1 = r;
      let kind: RoomKind = "room";
      while (stack.length) {
        const [x, y] = stack.pop()!;
        cells.push([x, y]);
        c0 = Math.min(c0, x); c1 = Math.max(c1, x); r0 = Math.min(r0, y); r1 = Math.max(r1, y);
        const ch = at(x, y);
        if (ch === "G") kind = "overrun";
        else if (ch === "T" && kind === "room") kind = "tanks";
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          if (isRoomChar(at(nx, ny), late) && !seen[ny * n + nx]) {
            seen[ny * n + nx] = 1;
            stack.push([nx, ny]);
          }
        }
      }
      const span = c1 - c0 + 1;
      const square = span === r1 - r0 + 1 && cells.length === span * span && span >= 2;
      if (square) {
        rooms.push({ col: c0, row: r0, span, kind, group: group++ });
        continue;
      }
      if (!freeform) throw new Error(`Blueprint room at column ${c0}, row ${r0} must be a filled square of at least 2×2`);
      rooms.push(...coverWithSquares(cells, at, kind, group++, late));
    }
  }

  const halls: BlueprintHall[] = [];
  const link = (a: string, b: string, axis: "h" | "v"): boolean =>
    joins(a, axis, late) && joins(b, axis, late) && !(isRoomChar(a, late) && isRoomChar(b, late));
  for (let r = 0; r < rows; r++) {
    let start = -1;
    for (let c = 0; c < n; c++) {
      const linked = link(at(c, r), at(c + 1, r), "h");
      if (linked && start < 0) start = c;
      if (!linked && start >= 0) {
        halls.push({ axis: "h", line: r, from: start, to: c });
        start = -1;
      }
    }
  }
  for (let c = 0; c < n; c++) {
    let start = -1;
    for (let r = 0; r < rows; r++) {
      const linked = link(at(c, r), at(c, r + 1), "v");
      if (linked && start < 0) start = r;
      if (!linked && start >= 0) {
        halls.push({ axis: "v", line: c, from: start, to: r });
        start = -1;
      }
    }
  }
  return { rooms, halls };
}

/**
 * The maximal squares (2×2 or bigger) inside a freeform room that together
 * cover every character of it. The biggest square keeps the room's kind; the
 * rest of an overrun room is "blighted" (Blight floor, no second core).
 */
function coverWithSquares(cells: number[][], at: (c: number, r: number) => string, kind: RoomKind, group: number, late = false): BlueprintRoom[] {
  const inRoom = (c: number, r: number): boolean => isRoomChar(at(c, r), late);
  const fits = (c: number, r: number, s: number): boolean => {
    for (let y = r; y < r + s; y++) for (let x = c; x < c + s; x++) if (!inRoom(x, y)) return false;
    return true;
  };
  const squares: { col: number; row: number; span: number }[] = [];
  for (const [c, r] of cells) {
    let s = 2;
    if (!fits(c, r, 2)) continue;
    while (fits(c, r, s + 1)) s++;
    squares.push({ col: c, row: r, span: s });
  }
  // Drop squares inside a bigger one.
  const inside = (a: { col: number; row: number; span: number }, b: { col: number; row: number; span: number }): boolean =>
    a !== b && a.col >= b.col && a.row >= b.row && a.col + a.span <= b.col + b.span && a.row + a.span <= b.row + b.span;
  const keep = squares.filter((a) => !squares.some((b) => inside(a, b) && !(b.span === a.span && b.col === a.col && b.row === a.row)));
  for (const [c, r] of cells) {
    if (!keep.some((q) => c >= q.col && c < q.col + q.span && r >= q.row && r < q.row + q.span)) {
      throw new Error(`Freeform room character at column ${c}, row ${r} must lie in a 2×2 block of the room`);
    }
  }
  keep.sort((a, b) => b.span - a.span || a.row - b.row || a.col - b.col);
  return keep.map((q, k) => ({
    ...q,
    kind: k === 0 ? kind : kind === "overrun" ? "blighted" : "room",
    group,
  }));
}

/** Sector distance (Chebyshev) of sector `index` from the world's starting sector. */
export function sectorDistance(def: LabWorldDef, index: number): number {
  const n = def.sectors;
  const col = index % n;
  const row = (index - col) / n;
  const sc = def.start % n;
  const sr = (def.start - sc) / n;
  return Math.max(Math.abs(col - sc), Math.abs(row - sr));
}

/** Tier band (0..2) of a sector: rises with distance from the starting sector. */
export function sectorZone(def: LabWorldDef, index: number): 0 | 1 | 2 {
  const d = sectorDistance(def, index);
  return d < def.bands[0] ? 0 : d < def.bands[1] ? 1 : 2;
}

/** Terrain tier (1..11) of a sector's ordinary blocks. */
export function sectorTier(def: LabWorldDef, index: number): number {
  return def.tierBase + sectorZone(def, index) + 1;
}

/** Map label of sector `index`, like "E5". */
export function sectorName(index: number, sectors = 9): string {
  const col = index % sectors;
  const row = (index - col) / sectors;
  return `${String.fromCharCode(65 + col)}${row + 1}`;
}

/** Placement of a world's blueprint inside the game world: centered on the world's middle cell. */
export interface LabFrame {
  /** World cell of the blueprint's top-left corner. */
  x0: number;
  y0: number;
  /** Which lab world this is. */
  def: LabWorldDef;
}

/** Width of a world's blueprint, in cells. */
export function labCells(def: LabWorldDef): number {
  return def.sectors * SECTOR_CELLS;
}

/**
 * Where the blueprint sits in a world of this size, or null if the world is
 * too small to hold it and its gates (small test worlds keep the procedural maze).
 */
export function labFrame(world: { width: number; height: number; centerX: number; centerY: number }, def: LabWorldDef = LAB_WORLDS[1]): LabFrame | null {
  const cells = labCells(def);
  const height = worldRows(def) * SECTOR_CELLS;
  const half = (cells - 1) / 2;
  const x0 = Math.round(world.centerX - half);
  const y0 = Math.round(world.centerY - (height - 1) / 2);
  const margin = def.gates.length > 0 ? GATE_THICKNESS + GATE_POCKET + 4 : 4;
  if (x0 < margin || y0 < margin || x0 + cells + margin > world.width || y0 + height + margin > world.height) return null;
  return { x0, y0, def };
}

/** Sector index of a world cell, or -1 outside the lab. */
export function sectorAtCell(frame: LabFrame, cx: number, cy: number): number {
  const n = frame.def.sectors;
  const cells = n * SECTOR_CELLS;
  const lx = cx - frame.x0;
  const ly = cy - frame.y0;
  if (lx < 0 || ly < 0 || lx >= cells || ly >= worldRows(frame.def) * SECTOR_CELLS) return -1;
  return Math.floor(ly / SECTOR_CELLS) * n + Math.floor(lx / SECTOR_CELLS);
}

/** Sector index of a world cell, clamped onto the lab's edge for cells outside it. */
export function nearestSector(frame: LabFrame, cx: number, cy: number): number {
  const n = frame.def.sectors;
  const col = Math.max(0, Math.min(n - 1, Math.floor((cx - frame.x0) / SECTOR_CELLS)));
  const row = Math.max(0, Math.min(worldRows(frame.def) - 1, Math.floor((cy - frame.y0) / SECTOR_CELLS)));
  return row * n + col;
}

/** Inclusive cell bounds of sector `index`. */
export function sectorBounds(frame: LabFrame, index: number): { x0: number; y0: number; x1: number; y1: number } {
  const n = frame.def.sectors;
  const col = index % n;
  const row = (index - col) / n;
  const x0 = frame.x0 + col * SECTOR_CELLS;
  const y0 = frame.y0 + row * SECTOR_CELLS;
  return { x0, y0, x1: x0 + SECTOR_CELLS - 1, y1: y0 + SECTOR_CELLS - 1 };
}

/** Parse a world's blueprint (cached: blueprints never change at run time). */
const parsed = new Map<LabWorldDef, Blueprint>();
export function worldBlueprint(def: LabWorldDef): Blueprint {
  let bp = parsed.get(def);
  if (!bp) parsed.set(def, (bp = parseBlueprint(def.blueprint, def.freeform, !!def.framework)));
  return bp;
}

/**
 * Turn the blueprint into a lab layout placed at `frame`. Rooms get a 2-cell
 * margin inside their characters for walls; hallways run between character
 * centers, 3-5 cells wide, and are lined up with the rooms they enter (see
 * `placeHalls`).
 */
export function buildAuthoredLayout(frame: LabFrame, blueprint: Blueprint = worldBlueprint(frame.def)): LabLayout {
  const def = frame.def;
  const rooms: LabRoom[] = [];
  const corridors: LabCorridorSegment[] = [];
  const charX = (c: number): number => frame.x0 + c * CHAR_CELLS;
  const charY = (r: number): number => frame.y0 + r * CHAR_CELLS;
  const zoneAt = (cx: number, cy: number): 0 | 1 | 2 => sectorZone(def, nearestSector(frame, cx, cy));
  for (const b of blueprint.rooms) {
    const x = charX(b.col) + 2;
    const y = charY(b.row) + 2;
    const size = b.span * CHAR_CELLS - 4;
    const center = { x: x + (size >> 1), y: y + (size >> 1) };
    rooms.push({
      id: rooms.length,
      zone: zoneAt(center.x, center.y),
      x,
      y,
      size,
      wallThickness: 1 + Math.floor(hash2(b.col, b.row, def.seed) * 2),
      sector: sectorAtCell(frame, center.x, center.y),
      kind: b.kind,
      group: b.group,
    });
  }
  corridors.push(...placeHalls(frame, blueprint, rooms, def.blueprint, def.seed).map((seg) => {
    seg.zone = zoneAt((seg.x0 + seg.x1) >> 1, (seg.y0 + seg.y1) >> 1);
    return seg;
  }));
  // Gates: a wide vestibule from the edge character's hallway out through the
  // lab's edge, a huge door, and a short passage beyond it.
  for (const g of def.gates) {
    const { door, pocket } = gateGeometry(frame, g);
    const vertical = g.side === "north" || g.side === "south";
    const inner = g.side === "east" || g.side === "south" ? -CHAR_CELLS - 2 : CHAR_CELLS + 2;
    corridors.push({ zone: zoneAt(door.x0, door.y0), axis: vertical ? "v" : "h",
      x0: vertical ? pocket.x0 : Math.min(pocket.x0, door.x0 + inner),
      x1: vertical ? pocket.x1 : Math.max(pocket.x1, door.x1 + inner),
      y0: vertical ? Math.min(pocket.y0, door.y0 + inner) : pocket.y0,
      y1: vertical ? Math.max(pocket.y1, door.y1 + inner) : pocket.y1,
      width: GATE_HALF * 2 + 1, wallThickness: 2, rubble: false, gate: true });
  }
  return { seed: def.seed, rooms, corridors, frame };
}

/** Interior cells a hallway opening keeps clear of a room's inner corners. */
const DOOR_MARGIN = 2;
/** Room faces shorter than this many cells take their hallways dead center. */
const CENTER_FACE_BELOW = 5 * CHAR_CELLS - 4;
/** Longest sideways step a hallway takes to line up with a room; bigger ones would snake. */
const JOG_MAX = 6;

interface CellRect { x0: number; y0: number; x1: number; y1: number }

const overlaps = (a: CellRect, b: CellRect, pad: number): boolean =>
  a.x0 - pad <= b.x1 && a.x1 + pad >= b.x0 && a.y0 - pad <= b.y1 && a.y1 + pad >= b.y0;

/** One blueprint hallway run while it is being lined up. */
interface HallPlan {
  h: BlueprintHall;
  width: number;
  halfLo: number;
  halfHi: number;
  wallThickness: number;
  rubble: boolean;
  /** Middle cell across the run (y for "h", x for "v"). */
  across: number;
  /** Inclusive carved extent along the run. */
  lo: number;
  hi: number;
  /** Room group at the `from` / `to` end, or -1 for a junction or dead end. */
  fromRoom: number;
  toRoom: number;
  /** Ends that turned into a jog and so no longer meet a junction. */
  jogged: { from: boolean; to: boolean };
}

/**
 * Turn blueprint hallway runs into corridor rectangles that meet rooms
 * cleanly. A run is drawn through character centers, so taken literally a
 * hallway entering a room's first or last row of characters (or any side of
 * a 2×2 room) runs flush along a wall or into a corner. Instead every opening
 * is lined up with the room face it enters: centered on faces up to four
 * characters long, and at least DOOR_MARGIN cells from the inner corners on
 * longer ones. A run whose rooms agree is shifted sideways as a whole; when
 * shifting would crowd another room or hallway, or the two rooms disagree,
 * the run keeps its line and jogs over in the character next to the room.
 * Hallway ends at junctions are trimmed or stretched to exactly cover the
 * hallways they meet, so corners are square and widths never leave nubs.
 */
export function placeHalls(frame: Pick<LabFrame, "x0" | "y0">, blueprint: Blueprint, rooms: LabRoom[], lines: readonly string[], seed: number): LabCorridorSegment[] {
  const mid = (CHAR_CELLS - 1) / 2;
  const charX = (c: number): number => frame.x0 + c * CHAR_CELLS;
  const charY = (r: number): number => frame.y0 + r * CHAR_CELLS;
  const group = new Map<number, number>();
  const key = (c: number, r: number): number => r * 4096 + c;
  for (const b of blueprint.rooms) {
    for (let r = b.row; r < b.row + b.span; r++) for (let c = b.col; c < b.col + b.span; c++) group.set(key(c, r), b.group);
  }
  const roomAt = (c: number, r: number): number => group.get(key(c, r)) ?? -1;
  const squares = new Map<number, number>();
  for (const b of blueprint.rooms) squares.set(b.group, (squares.get(b.group) ?? 0) + 1);
  // Along/across helpers: "h" runs along columns, "v" runs along rows.
  const alongCell = (h: BlueprintHall, k: number): number => (h.axis === "h" ? charX(k) : charY(k)) + mid;
  const acrossOrigin = (h: BlueprintHall, j: number): number => (h.axis === "h" ? charY(j) : charX(j));
  const roomOf = (h: BlueprintHall, k: number, j: number): number => (h.axis === "h" ? roomAt(k, j) : roomAt(j, k));
  const charOf = (h: BlueprintHall, k: number): string => (h.axis === "h" ? lines[h.line]?.[k] : lines[k]?.[h.line]) ?? ".";
  const rectOf = (axis: "h" | "v", lo: number, hi: number, across: number, halfLo: number, halfHi: number): CellRect =>
    axis === "h"
      ? { x0: lo, x1: hi, y0: across - halfLo, y1: across + halfHi }
      : { x0: across - halfLo, x1: across + halfHi, y0: lo, y1: hi };

  const plans: HallPlan[] = blueprint.halls.map((h) => {
    const roll = hash2(h.line * 3 + (h.axis === "h" ? 0 : 1), h.from, seed + 5);
    const width = 3 + Math.floor(roll * 3);
    const halfLo = Math.floor((width - 1) / 2);
    const halfHi = width - 1 - halfLo;
    return {
      h, width, halfLo, halfHi,
      wallThickness: 1 + Math.floor(hash2(h.from, h.line, seed + 9) * 2),
      rubble: hash2(h.to, h.line, seed + 13) < FACILITY.rubbleCorridorChance,
      across: acrossOrigin(h, h.line) + mid,
      lo: alongCell(h, h.from) - halfLo,
      hi: alongCell(h, h.to) + halfHi,
      fromRoom: roomOf(h, h.from, h.line),
      toRoom: roomOf(h, h.to, h.line),
      jogged: { from: false, to: false },
    };
  });
  const original = plans.map((p) => rectOf(p.h.axis, p.lo, p.hi, p.across, p.halfLo, p.halfHi));
  /** Do two runs share a character (cross, touch at a junction or meet end to end)? */
  const connected = (a: BlueprintHall, b: BlueprintHall): boolean =>
    a.axis === b.axis
      ? a.line === b.line && a.from <= b.to && b.from <= a.to
      : b.line >= a.from && b.line <= a.to && a.line >= b.from && a.line <= b.to;

  /** Would this rectangle of plan `p` crowd a room or hallway it does not belong to? */
  const crowds = (p: HallPlan, rect: CellRect): boolean => {
    for (const r of rooms) {
      if (r.group === p.fromRoom || r.group === p.toRoom) continue;
      if (overlaps(rect, { x0: r.x, y0: r.y, x1: r.x + r.size - 1, y1: r.y + r.size - 1 }, 3)) return true;
    }
    for (let i = 0; i < plans.length; i++) {
      const q = plans[i];
      if (q === p || connected(p.h, q.h)) continue;
      if (overlaps(rect, original[i], 2)) return true;
    }
    return false;
  };

  /** Allowed middle cells for a run entering room `g` at character `k`; `side` steps back into the hallway. */
  const doorRange = (p: HallPlan, k: number, g: number, side: number): { min: number; max: number; center: number; short: boolean; small: boolean } => {
    const h = p.h;
    const onFace = (j: number): boolean => roomOf(h, k, j) === g && roomOf(h, k + side, j) !== g;
    let j0 = h.line, j1 = h.line;
    while (onFace(j0 - 1)) j0--;
    while (onFace(j1 + 1)) j1++;
    const faceLo = acrossOrigin(h, j0) + 2;
    const faceHi = acrossOrigin(h, j1) + CHAR_CELLS - 3;
    // The opening's middle is across + (halfHi - halfLo) / 2.
    const center = Math.floor((faceLo + faceHi - (p.halfHi - p.halfLo)) / 2);
    const min = faceLo + DOOR_MARGIN + p.halfLo;
    const max = faceHi - DOOR_MARGIN - p.halfHi;
    // Only plain square rooms are centered; freeform shapes just keep clear of corners.
    const short = faceHi - faceLo + 1 < CENTER_FACE_BELOW;
    const small = short && squares.get(g) === 1;
    return min > max ? { min: center, max: center, center, short, small } : { min, max, center, short, small };
  };

  const extra: LabCorridorSegment[] = [];
  const segment = (p: HallPlan, axis: "h" | "v", r: CellRect, rubble = false): LabCorridorSegment => ({
    zone: 0, axis, ...r, width: p.width, wallThickness: p.wallThickness, rubble,
  });
  const clamp = (v: number, r: { min: number; max: number }): number => Math.min(r.max, Math.max(r.min, v));
  /** The square where a run steps sideways from `a` to `b` at along-cell `c`. */
  const bendRect = (p: HallPlan, c: number, a: number, b: number): CellRect =>
    rectOf(p.h.axis, c - p.halfLo, c + p.halfHi, Math.min(a, b), p.halfLo, Math.max(a, b) - Math.min(a, b) + p.halfHi);

  for (const p of plans) {
    const h = p.h;
    const perp = h.axis === "h" ? "v" : "h";
    const ends = [
      { at: "from" as const, k: h.from, g: p.fromRoom, side: 1 },
      { at: "to" as const, k: h.to, g: p.toRoom, side: -1 },
    ].filter((e) => e.g >= 0).map((e) => ({ ...e, ...doorRange(p, e.k, e.g, e.side) }));
    if (ends.length === 0) continue;
    const off = ends.filter((e) => p.across < e.min || p.across > e.max);
    // Small rooms read best with their doors centered, even when a run already clears the corners.
    const wantsCenter = ends.some((e) => e.small && p.across !== e.center);
    if (off.length === 0 && !wantsCenter) continue;
    const both = { min: Math.max(...ends.map((e) => e.min)), max: Math.min(...ends.map((e) => e.max)) };
    let bulkhead = false;
    for (let k = h.from; k <= h.to; k++) if (charOf(h, k) === "=") bulkhead = true;
    if (both.min <= both.max) {
      if (bulkhead) continue;
      // Aim for the middle of short faces, and stay put on long ones.
      const goal = Math.round(ends.reduce((s, e) => s + (e.short ? e.center : clamp(p.across, e)), 0) / ends.length);
      const tries = [clamp(goal, both), clamp(p.across, both)];
      const t = tries.find((v) => !crowds(p, rectOf(h.axis, p.lo, p.hi, v, p.halfLo, p.halfHi)));
      if (t !== undefined) {
        p.across = t;
        continue;
      }
      if (off.length === 0) continue;
    } else if (ends.length === 2) {
      // The two rooms want different lines: one step in the middle of the run.
      const [a, b] = ends;
      const ta = clamp(p.across, a);
      const tb = clamp(p.across, b);
      const km = (h.from + h.to) >> 1;
      if (km > h.from && km < h.to && !bulkhead && Math.abs(ta - tb) <= JOG_MAX) {
        const c = alongCell(h, km);
        const first = rectOf(h.axis, p.lo, c + p.halfHi, ta, p.halfLo, p.halfHi);
        const second = rectOf(h.axis, c - p.halfLo, p.hi, tb, p.halfLo, p.halfHi);
        const bend = bendRect(p, c, ta, tb);
        if (!crowds(p, first) && !crowds(p, second) && !crowds(p, bend)) {
          p.across = ta;
          p.hi = c + p.halfHi;
          extra.push(segment(p, h.axis, second, p.rubble), segment(p, perp, bend));
          continue;
        }
      }
    }
    if (bulkhead) continue;
    // Crowded: keep the run's line and step over in the character before the room.
    for (const e of off) {
      const kj = e.k + e.side;
      if (kj <= h.from || kj >= h.to) continue;
      const t = clamp(p.across, e);
      if (Math.abs(t - p.across) > JOG_MAX) continue;
      const c = alongCell(h, kj);
      const stub = rectOf(h.axis, e.at === "to" ? c - p.halfLo : p.lo, e.at === "to" ? p.hi : c + p.halfHi, t, p.halfLo, p.halfHi);
      const bend = bendRect(p, c, p.across, t);
      if (crowds(p, stub) || crowds(p, bend)) continue;
      extra.push(segment(p, h.axis, stub), segment(p, perp, bend));
      if (e.at === "to") p.hi = c + p.halfHi;
      else p.lo = c - p.halfLo;
      p.jogged[e.at] = true;
    }
  }

  // Square up junctions: an end that meets crossing hallways covers exactly them.
  const lo = plans.map((p) => p.lo);
  const hi = plans.map((p) => p.hi);
  plans.forEach((p, i) => {
    const h = p.h;
    for (const end of ["from", "to"] as const) {
      if ((end === "from" ? p.fromRoom : p.toRoom) >= 0 || p.jogged[end]) continue;
      const k = end === "from" ? h.from : h.to;
      let a = Infinity, b = -Infinity;
      for (const q of plans) {
        if (q.h.axis === h.axis || q.h.line !== k || h.line < q.h.from || h.line > q.h.to) continue;
        a = Math.min(a, q.across - q.halfLo);
        b = Math.max(b, q.across + q.halfHi);
      }
      if (a > b) continue;
      if (end === "from") lo[i] = a;
      else hi[i] = b;
    }
  });
  const out = plans.map((p, i) => segment(p, p.h.axis, rectOf(p.h.axis, lo[i], hi[i], p.across, p.halfLo, p.halfHi), p.rubble));
  return out.concat(extra);
}

/** Inclusive cell bounds of a gate's door and of the passage beyond it. */
export function gateGeometry(frame: LabFrame, g: GateDef): { door: { x0: number; y0: number; x1: number; y1: number }; pocket: { x0: number; y0: number; x1: number; y1: number } } {
  const cells = labCells(frame.def);
  if (g.side === "north" || g.side === "south") {
    const cx = frame.x0 + ((g.col ?? 0) * SECTOR_CHARS + 3) * CHAR_CELLS + (CHAR_CELLS - 1) / 2;
    const edge = g.side === "south" ? frame.y0 + worldRows(frame.def) * SECTOR_CELLS : frame.y0 - GATE_THICKNESS;
    return { door: { x0: cx - GATE_HALF - 1, x1: cx + GATE_HALF + 1, y0: edge, y1: edge + GATE_THICKNESS - 1 },
      pocket: { x0: cx - GATE_HALF, x1: cx + GATE_HALF,
        y0: g.side === "south" ? edge + GATE_THICKNESS : edge - GATE_POCKET,
        y1: g.side === "south" ? edge + GATE_THICKNESS + GATE_POCKET - 1 : edge - 1 } };
  }
  const cy = frame.y0 + (g.row * SECTOR_CHARS + 3) * CHAR_CELLS + (CHAR_CELLS - 1) / 2;
  const y0 = cy - GATE_HALF - 1;
  const y1 = cy + GATE_HALF + 1;
  if (g.side === "east") {
    const x0 = frame.x0 + cells;
    return {
      door: { x0, y0, x1: x0 + GATE_THICKNESS - 1, y1 },
      pocket: { x0: x0 + GATE_THICKNESS, y0: cy - GATE_HALF, x1: x0 + GATE_THICKNESS + GATE_POCKET - 1, y1: cy + GATE_HALF },
    };
  }
  const x1 = frame.x0 - 1;
  return {
    door: { x0: x1 - GATE_THICKNESS + 1, y0, x1, y1 },
    pocket: { x0: x1 - GATE_THICKNESS - GATE_POCKET + 1, y0: cy - GATE_HALF, x1: x1 - GATE_THICKNESS, y1: cy + GATE_HALF },
  };
}

/** World cell of a special-upgrade placeholder. */
export function upgradeSpotCell(frame: LabFrame, spot: UpgradeSpotDef): { cx: number; cy: number } {
  const mid = (CHAR_CELLS - 1) / 2;
  return { cx: frame.x0 + spot.col * CHAR_CELLS + mid, cy: frame.y0 + spot.row * CHAR_CELLS + mid };
}

/** Sector holding a special-upgrade placeholder. */
export function upgradeSpotSector(def: LabWorldDef, spot: UpgradeSpotDef): number {
  return Math.floor(spot.row / SECTOR_CHARS) * def.sectors + Math.floor(spot.col / SECTOR_CHARS);
}

/**
 * World cell where a squad deploying into sector `index` lands: the middle of
 * the sector's biggest room that is not overrun, else of any room, else the
 * hallway nearest the sector's middle (where a small landing clearing is cut).
 */
export function sectorSpawnCell(frame: LabFrame, index: number): { cx: number; cy: number } {
  const def = frame.def;
  const lines = def.blueprint;
  const n = def.sectors;
  const col = index % n;
  const row = (index - col) / n;
  const c0 = col * SECTOR_CHARS;
  const r0 = row * SECTOR_CHARS;
  const inSector = (c: number, r: number): boolean => c >= c0 && c < c0 + SECTOR_CHARS && r >= r0 && r < r0 + SECTOR_CHARS;
  const overlapsSector = (b: { col: number; row: number; span: number }): boolean =>
    b.col + b.span > c0 && b.col < c0 + SECTOR_CHARS && b.row + b.span > r0 && b.row < r0 + SECTOR_CHARS;
  const allRooms = worldBlueprint(def).rooms;
  const rooms = allRooms.filter((b) => inSector(b.col + ((b.span - 1) >> 1), b.row + ((b.span - 1) >> 1)));
  const rank: Record<RoomKind, number> = { room: 0, tanks: 1, blighted: 2, overrun: 3 };
  rooms.sort((a, b) => rank[a.kind] - rank[b.kind] || b.span - a.span);
  if (rooms.length > 0) {
    const b = rooms[0];
    const size = b.span * CHAR_CELLS - 4;
    const cx = frame.x0 + b.col * CHAR_CELLS + 2 + (size >> 1);
    const cy = frame.y0 + b.row * CHAR_CELLS + 2 + (size >> 1);
    const bc = Math.floor((cx - frame.x0) / CHAR_CELLS);
    const br = Math.floor((cy - frame.y0) / CHAR_CELLS);
    if (!def.framework || lines[br]?.[bc] !== "#") return { cx, cy };
    let bestC = bc, bestR = br, bestD = Infinity;
    for (let r = Math.max(r0, b.row); r < Math.min(r0 + SECTOR_CHARS, b.row + b.span); r++) {
      for (let c = Math.max(c0, b.col); c < Math.min(c0 + SECTOR_CHARS, b.col + b.span); c++) {
        const ch = lines[r]?.[c];
        if (!ch || ch === "." || ch === "#") continue;
        const d = Math.abs(c - bc) + Math.abs(r - br);
        if (d < bestD) { bestD = d; bestC = c; bestR = r; }
      }
    }
    const half = (CHAR_CELLS - 1) >> 1;
    return { cx: frame.x0 + bestC * CHAR_CELLS + half, cy: frame.y0 + bestR * CHAR_CELLS + half };
  }
  // If a cross-border room overlaps this sector without its center inside, pick an open cell in that overlap
  if (def.framework) {
    const overlap = allRooms.filter(overlapsSector).sort((a, b) => b.span - a.span);
    if (overlap.length > 0) {
      const mid = (SECTOR_CHARS - 1) / 2;
      let bestC = -1, bestR = -1, bestD = Infinity;
      for (let r = r0; r < r0 + SECTOR_CHARS; r++) {
        for (let c = c0; c < c0 + SECTOR_CHARS; c++) {
          const ch = lines[r]?.[c];
          if (!ch || ch === "." || ch === "#" || "-|=".includes(ch)) continue;
          const d = Math.abs(c - c0 - mid) + Math.abs(r - r0 - mid);
          if (d < bestD) { bestD = d; bestC = c; bestR = r; }
        }
      }
      if (bestC >= 0) {
        const half = (CHAR_CELLS - 1) >> 1;
        return { cx: frame.x0 + bestC * CHAR_CELLS + half, cy: frame.y0 + bestR * CHAR_CELLS + half };
      }
    }
  }
  const mid = (SECTOR_CHARS - 1) / 2;
  let best = { c: c0 + mid, r: r0 + mid };
  let bestD = Infinity;
  for (let r = r0; r < r0 + SECTOR_CHARS; r++) {
    for (let c = c0; c < c0 + SECTOR_CHARS; c++) {
      if (!"-|+".includes(lines[r][c])) continue;
      const d = Math.abs(c - c0 - mid) + Math.abs(r - r0 - mid);
      if (d < bestD) {
        bestD = d;
        best = { c, r };
      }
    }
  }
  const half = (CHAR_CELLS - 1) / 2;
  return { cx: frame.x0 + best.c * CHAR_CELLS + half, cy: frame.y0 + best.r * CHAR_CELLS + half };
}
