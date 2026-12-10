import { Block, type PlaceableBlock } from '../blocks';
import type { Vec3 } from '../player';
import type { VoxelWorld } from '../world';
import { TILE_SIZE, tileForFace } from './materials';
import { FACE_CORNERS, FACE_TRIANGLES, FACES } from './mesh';

const maxBursts = 8;
const shardsPerBurst = 14;
const tileCrop = 3;
export const DEBRIS_STRIDE = 6; // x, y, z, atlas u/v in pixels, light

interface Shard {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
  u: number;
  v: number;
}

interface Burst {
  block: PlaceableBlock;
  start: number;
  lifetime: number;
  shards: Shard[];
}

export function createBlockDebris() {
  const bursts: Burst[] = [];
  const data = new Float32Array(maxBursts * shardsPerBurst * FACES.length * FACE_TRIANGLES.length * DEBRIS_STRIDE);

  function emit(at: Vec3, block: PlaceableBlock, time: number, reducedMotion = false): void {
    const shards: Shard[] = [];
    let seed = (Math.imul(at.x + 1, 73856093) ^ Math.imul(at.y + 1, 19349663) ^ Math.imul(at.z + 1, 83492791) ^ block) >>> 0;
    function random(): number {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    }
    for (let i = 0; i < (reducedMotion ? 6 : shardsPerBurst); i++) {
      const dx = random() - 0.5;
      const dz = random() - 0.5;
      shards.push({
        x: at.x + 0.5 + dx * 0.82, y: at.y + 0.2 + random() * 0.65, z: at.z + 0.5 + dz * 0.82,
        vx: dx * 3.6, vy: 1.4 + random() * 2.3, vz: dz * 3.6, size: (1 + Math.floor(random() * 2)) / TILE_SIZE,
        u: Math.floor(random() * (TILE_SIZE - tileCrop + 1)), v: Math.floor(random() * (TILE_SIZE - tileCrop + 1)),
      });
    }
    if (bursts.length === maxBursts) bursts.shift();
    bursts.push({ block, start: time, lifetime: reducedMotion ? 280 : 480, shards });
  }

  function vertices(world: VoxelWorld, time: number): Float32Array<ArrayBuffer> {
    let offset = 0;
    for (let i = 0; i < bursts.length;) {
      const burst = bursts[i]!;
      const age = Math.max(0, time - burst.start);
      if (age >= burst.lifetime) { bursts.splice(i, 1); continue; }
      i++;
      const t = age / 1000;
      const scale = Math.min(1, (1 - age / burst.lifetime) * 2.5);
      for (const shard of burst.shards) {
        const x = shard.x + shard.vx * t;
        const y = shard.y + shard.vy * t - 5.5 * t * t;
        const z = shard.z + shard.vz * t;
        if (world.get(Math.floor(x), Math.floor(y), Math.floor(z)) !== Block.Air) continue;
        const size = shard.size * scale;
        for (const { origin, right, down, normal, light } of FACES) {
          const tile = tileForFace(burst.block, normal[1]);
          for (const index of FACE_TRIANGLES) {
            const [u, v] = FACE_CORNERS[index];
            data[offset++] = x + (origin[0] + right[0] * u + down[0] * v - 0.5) * size;
            data[offset++] = y + (origin[1] + right[1] * u + down[1] * v - 0.5) * size;
            data[offset++] = z + (origin[2] + right[2] * u + down[2] * v - 0.5) * size;
            data[offset++] = tile.u + shard.u + u * tileCrop;
            data[offset++] = tile.v + shard.v + v * tileCrop;
            data[offset++] = light / 255;
          }
        }
      }
    }
    return data.subarray(0, offset);
  }

  return { emit, vertices, active: () => bursts.length > 0, clear: () => { bursts.length = 0; } };
}
