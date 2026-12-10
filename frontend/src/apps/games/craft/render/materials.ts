import { Block } from '../blocks';

const TILE_SIZE = 16;
const TILE_STRIDE = TILE_SIZE + 2;
const TILES_ACROSS = 4;
export const ATLAS_WIDTH = 128;
export const ATLAS_HEIGHT = 64;

type Color = readonly [number, number, number];
type Pattern = (x: number, y: number) => Color;

// Seeded independently of terrain: these are original, repeatable 16×16 sprites.
function grain(x: number, y: number, salt: number): number {
  let hash = Math.imul((x & 15) + 19, 0x7feb352d) ^ Math.imul((y & 15) + 23, 0x846ca68b) ^ salt;
  hash = Math.imul(hash ^ (hash >>> 16), 0x45d9f3b);
  return ((hash ^ (hash >>> 16)) >>> 24) / 255;
}

function patches(x: number, y: number, size: number, salt: number): number {
  const x0 = Math.floor(x / size) * size;
  const y0 = Math.floor(y / size) * size;
  const u = (x - x0) / size;
  const v = (y - y0) / size;
  const a = grain(x0, y0, salt) * (1 - u) + grain(x0 + size, y0, salt) * u;
  const b = grain(x0, y0 + size, salt) * (1 - u) + grain(x0 + size, y0 + size, salt) * u;
  return a * (1 - v) + b * v;
}

function tone([r, g, b]: Color, shade: number): Color {
  return [r + shade, g + shade, b + shade];
}

function grass(x: number, y: number): Color {
  const tuft = patches(x, y, 4, 379);
  const speck = grain(x, y, 59);
  const shade = (tuft - 0.5) * 48 + (speck - 0.5) * 21;
  const blade = grain(x, y + 1, 99);
  if (blade > 0.96 && speck > 0.36) return tone([112, 172, 65], shade * 0.4);
  if (grain(x, y, 99) > 0.96) return tone([66, 132, 53], shade * 0.6);
  return tone([88, 155, 67], shade);
}

function dirt(x: number, y: number): Color {
  const speck = grain(x, y, 683);
  const shade = (patches(x, y, 4, 365) - 0.5) * 36 + (speck - 0.5) * 28;
  if (speck > 0.93) return tone([149, 118, 87], shade * 0.4);
  if (grain(x + 1, y, 683) > 0.93) return tone([103, 75, 55], shade * 0.6);
  return tone([129, 93, 65], shade);
}

const GRASS_LIP = [4, 5, 5, 3, 3, 4, 6, 5, 3, 3, 4, 4, 6, 5, 4, 3] as const;
function grassSide(x: number, y: number): Color {
  const lip = GRASS_LIP[x] ?? 4;
  if (y < lip) return tone(grass(x, y), y === lip - 1 ? -14 : y === 0 ? 6 : -2);
  return tone(dirt(x, y), y === lip ? -14 : 0);
}

function stone(x: number, y: number): Color {
  const speck = grain(x, y, 918);
  const cloud = patches(x, y, 4, 203);
  const shade = (cloud - 0.5) * 39 + (speck - 0.5) * 16;
  const base: Color = speck > 0.94 ? [145, 150, 151] : cloud < 0.38 ? [115, 125, 131] : [127, 137, 141];
  return tone(base, shade);
}

function sand(x: number, y: number): Color {
  const speck = grain(x, y, 359);
  const shade = (patches(x, y, 4, 817) - 0.5) * 17 + (speck - 0.5) * 19;
  if (speck > 0.98) return tone([184, 153, 109], shade * 0.5);
  if (speck < 0.055) return tone([227, 203, 156], shade * 0.5);
  return tone([216, 190, 139], shade);
}

function bark(x: number, y: number): Color {
  const bend = (x > 8 && y > 9 ? -1 : 0) + (x < 7 && y < 4 ? 1 : 0);
  const ridge = grain(x + bend, 0, 570);
  const shade = (ridge - 0.5) * 52 + (grain(x, y, 596) - 0.5) * 16;
  const base: Color = ridge < 0.24 ? [88, 61, 46] : [123, 86, 58];
  return tone(base, shade);
}

function rings(x: number, y: number): Color {
  const speck = grain(x, y, 551);
  const shade = (speck - 0.5) * 14;
  const radius = Math.hypot((x - 7) * 0.92, y - 8) + (patches(x, y, 4, 933) - 0.5) * 1.3;
  if (Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5)) > 7 || radius > 8.4) return bark(x, y);
  if (radius < 1.1) return tone([124, 81, 53], shade);
  if (Math.abs(radius - 2.4) < 0.45 || Math.abs(radius - 4.5) < 0.46 || Math.abs(radius - 6.5) < 0.4) {
    return tone([149, 105, 62], shade);
  }
  return tone([188, 142, 88], shade + radius * 0.8);
}

function leaves(x: number, y: number): Color {
  const bough = patches(x, y, 4, 462);
  const speck = grain(x, y, 937);
  const shade = (bough - 0.5) * 62 + (speck - 0.5) * 29;
  if (bough < 0.42 && speck < 0.47) return tone([53, 102, 60], shade);
  if (bough > 0.60 && (speck > 0.73 || grain(x + 1, y, 937) > 0.92)) return tone([70, 138, 61], shade);
  return tone([59, 127, 61], shade);
}

const PLANK_JOINTS = [4, 12, 7, 2] as const;
function planks(x: number, y: number): Color {
  const row = Math.floor(y / 4);
  const stripe = y % 4;
  const shade = (grain(0, row + 4, 405) - 0.5) * 27 + (grain(x, y, 633) - 0.5) * 16;
  const joint = PLANK_JOINTS[row];
  if (stripe === 0 || x === joint) return tone([119, 82, 55], shade);
  if (stripe === 1) return tone([201, 153, 99], shade);
  return tone([185, 135, 81], shade + (patches(x, y, 4, 199) - 0.5) * 20);
}

function bedrock(x: number, y: number): Color {
  const fleck = grain(x, y, 626);
  const fissure = patches(x + y, y, 4, 471);
  const shade = (fissure - 0.5) * 48 + (fleck - 0.5) * 22;
  return tone(fissure > 0.67 ? [78, 82, 88] : [56, 61, 67], shade);
}

const DIRT = 0;
const GRASS_TOP = 1;
const GRASS_SIDE = 2;
const STONE = 3;
const SAND = 4;
const BARK = 5;
const RINGS = 6;
const LEAVES = 7;
const PLANKS = 8;
const BEDROCK = 9;
const PATTERNS: readonly Pattern[] = [dirt, grass, grassSide, stone, sand, bark, rings, leaves, planks, bedrock];

interface Tile {
  readonly u: number;
  readonly v: number;
  // Horizontal/vertical mirror bits. Keep bark/lips upright and plank seams aligned.
  readonly variation: number;
}

function tileInfo(index: number): Tile {
  return {
    u: index % TILES_ACROSS * TILE_STRIDE + 1,
    v: Math.floor(index / TILES_ACROSS) * TILE_STRIDE + 1,
    variation: index === PLANKS ? 0 : index === GRASS_SIDE || index === BARK ? 1 : 3,
  };
}

const TILES = PATTERNS.map((_, index) => tileInfo(index));
const DEFAULT_TILE = tileInfo(DIRT);

export function tileForFace(block: Block, normalY: number): Tile {
  let index: number;
  switch (block) {
    case Block.Grass: index = normalY > 0 ? GRASS_TOP : normalY < 0 ? DIRT : GRASS_SIDE; break;
    case Block.Stone: index = STONE; break;
    case Block.Sand: index = SAND; break;
    case Block.Log: index = normalY === 0 ? BARK : RINGS; break;
    case Block.Leaves: index = LEAVES; break;
    case Block.Planks: index = PLANKS; break;
    case Block.Bedrock: index = BEDROCK; break;
    default: index = DIRT;
  }
  return TILES[index] ?? DEFAULT_TILE;
}

export function atlasPixels(): Uint8ClampedArray<ArrayBuffer> {
  const rgba = new Uint8ClampedArray(ATLAS_WIDTH * ATLAS_HEIGHT * 4);
  for (const [index, pattern] of PATTERNS.entries()) {
    const { u, v } = TILES[index] ?? DEFAULT_TILE;
    // Duplicate the four tile edges into a one-texel gutter for atlas-safe nearest sampling.
    for (let y = -1; y <= TILE_SIZE; y++) {
      for (let x = -1; x <= TILE_SIZE; x++) {
        const color = pattern(Math.max(0, Math.min(TILE_SIZE - 1, x)), Math.max(0, Math.min(TILE_SIZE - 1, y)));
        const pixel = ((v + y) * ATLAS_WIDTH + u + x) * 4;
        rgba[pixel] = color[0];
        rgba[pixel + 1] = color[1];
        rgba[pixel + 2] = color[2];
        rgba[pixel + 3] = 255;
      }
    }
  }
  return rgba;
}

export { TILE_SIZE };
