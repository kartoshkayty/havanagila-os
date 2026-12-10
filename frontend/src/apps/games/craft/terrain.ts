import { Block } from './blocks';

export function voxelIndex(size: number, x: number, y: number, z: number): number {
  return (y * size + z) * size + x;
}

function randomAt(seed: number, x: number, z: number): number {
  let hash = seed ^ Math.imul(x, 0x9e3779b1) ^ Math.imul(z, 0x85ebca77);
  hash = Math.imul(hash ^ (hash >>> 16), 0x7feb352d);
  hash = Math.imul(hash ^ (hash >>> 15), 0x846ca68b);
  return ((hash ^ (hash >>> 16)) >>> 0) / 0x100000000;
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smooth(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return clamped * clamped * (3 - 2 * clamped);
}

function noise(seed: number, x: number, z: number, scale: number): number {
  const u = x / scale;
  const v = z / scale;
  const a = Math.floor(u);
  const b = Math.floor(v);
  const s = smooth(u - a);
  return mix(
    mix(randomAt(seed, a, b), randomAt(seed, a + 1, b), s),
    mix(randomAt(seed, a, b + 1), randomAt(seed, a + 1, b + 1), s),
    smooth(v - b),
  );
}

function hill(x: number, z: number, cx: number, cz: number, rx: number, rz: number): number {
  return Math.exp(-0.5 * (((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2));
}

function meadowDistance(x: number, z: number): number {
  return Math.hypot((x - 32) / 12, (z - 36) / 9);
}

function groundHeight(seed: number, x: number, z: number, height: number): number {
  // Two shoulders frame the valley looking north; the distant hill closes the skyline.
  const west = 7.2 * hill(x, z, 17, 15, 10, 11);
  const east = 8.7 * hill(x, z, 48, 16, 10, 12);
  const north = 7.0 * hill(x, z, 33, 4, 9, 8);
  const back = 5.5 * hill(x, z, 52, 51, 12, 10) + 4.9 * hill(x, z, 8, 48, 10, 12);
  const valley = 2.3 * hill(x, z, 33, 24, 8, 12);
  const rolls = 6.0 * (noise(seed ^ 0x7f4a, x, z, 16) - 0.5);
  const detail = 2.3 * (noise(seed ^ 0x19a1, x, z, 6) - 0.5);
  const terrain = 8.0 + west + east + north + back - valley + rolls + detail;
  const meadow = 9 + 0.9 * (noise(seed ^ 0xf1d3, x, z, 7) - 0.5);
  const surface = mix(meadow, terrain, smooth((meadowDistance(x, z) - 0.57) / 0.78));
  return Math.max(3, Math.min(height - 9, Math.round(surface)));
}

function plantTree(blocks: Uint8Array, size: number, seed: number, x: number, y: number, z: number): void {
  const trunkHeight = 3 + Math.floor(randomAt(seed ^ 0x40cb, x, z) * 3);
  const crown = y + trunkHeight;
  for (let dy = -2; dy <= 1; dy += 1) {
    const radius = dy < 0 ? 2 : 1;
    for (let dz = -radius; dz <= radius; dz += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        const corner = Math.abs(dx) === radius && Math.abs(dz) === radius;
        if (corner && (dy === 1 || randomAt(seed + dy, x + dx, z + dz) < 0.72)) continue;
        const index = voxelIndex(size, x + dx, crown + dy, z + dz);
        if (blocks[index] === Block.Air) blocks[index] = Block.Leaves;
      }
    }
  }
  for (let dy = 1; dy <= trunkHeight; dy += 1) {
    blocks[voxelIndex(size, x, y + dy, z)] = Block.Log;
  }
}

export function generateTerrain(seed: number, size: number, height: number): Uint8Array {
  const blocks = new Uint8Array(size * size * height);
  const surfaces = new Uint8Array(size * size);
  const surfaceAt = (x: number, z: number): number => surfaces[z * size + x] ?? 0;
  for (let z = 0; z < size; z += 1) {
    for (let x = 0; x < size; x += 1) {
      surfaces[z * size + x] = groundHeight(seed, x, z, height);
    }
  }

  for (let z = 0; z < size; z += 1) {
    for (let x = 0; x < size; x += 1) {
      const surface = surfaceAt(x, z);
      const slope = Math.max(
        surface - surfaceAt(Math.max(0, x - 1), z),
        surface - surfaceAt(Math.min(size - 1, x + 1), z),
        surface - surfaceAt(x, Math.max(0, z - 1)),
        surface - surfaceAt(x, Math.min(size - 1, z + 1)),
      );
      const sandPatch = Math.max(hill(x, z, 23, 24, 4.0, 2.6), hill(x, z, 44, 31, 4.5, 3.2), hill(x, z, 53, 58, 6, 4));
      const sand = meadowDistance(x, z) > 0.73 && sandPatch + (noise(seed ^ 0x33f0, x, z, 3) - 0.5) * 0.65 > 0.74;
      const rocky = surface >= 13 && slope >= 1 && noise(seed ^ 0x81b6, x, z, 5) > (slope >= 2 ? 0.46 : 0.72);
      const soilDepth = 2 + (randomAt(seed ^ 0x4a1d, x, z) > 0.67 ? 1 : 0);
      blocks[voxelIndex(size, x, 0, z)] = Block.Bedrock;
      for (let y = 1; y <= surface; y += 1) {
        let block: Block = Block.Stone;
        if (!rocky && y > surface - soilDepth) {
          block = sand ? Block.Sand : y === surface ? Block.Grass : Block.Dirt;
        }
        blocks[voxelIndex(size, x, y, z)] = block;
      }
    }
  }

  // Jittered cells keep trees separated; clumps leave the foreground and valley open.
  for (let gz = 3; gz < size - 5; gz += 5) {
    for (let gx = 3; gx < size - 5; gx += 5) {
      const x = gx + Math.floor(randomAt(seed ^ 0x5d57, gx, gz) * 3);
      const z = gz + Math.floor(randomAt(seed ^ 0xd31e, gx, gz) * 3);
      if (meadowDistance(x, z) < 1.15 || (z > 16 && z < 34 && Math.abs(x - 33) < 4)) continue;
      const grove = Math.max(
        hill(x, z, 17, 30, 7, 9),
        hill(x, z, 46, 24, 8, 11),
        hill(x, z, 30, 9, 8, 6),
        hill(x, z, 46, 49, 13, 10),
        hill(x, z, 13, 51, 11, 9),
      );
      if (randomAt(seed ^ 0xa56e, gx, gz) > 0.13 + 0.60 * grove) continue;
      const y = surfaceAt(x, z);
      if (blocks[voxelIndex(size, x, y, z)] === Block.Grass) plantTree(blocks, size, seed, x, y, z);
    }
  }
  return blocks;
}
