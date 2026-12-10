import { Block, isBlock } from './blocks';
import { generateTerrain, voxelIndex } from './terrain';

export const WORLD_SIZE = 64;
export const WORLD_HEIGHT = 32;
export const DEFAULT_SEED = 0x48415641; // “HAVA”
export const WORLD_VOLUME = WORLD_SIZE * WORLD_HEIGHT * WORLD_SIZE;

export interface VoxelWorld {
  readonly seed: number;
  get(x: number, y: number, z: number): Block;
  set(x: number, y: number, z: number, block: Block): boolean;
}

export function inWorld(x: number, y: number, z: number): boolean {
  return Number.isInteger(x) && x >= 0 && x < WORLD_SIZE
    && Number.isInteger(y) && y >= 0 && y < WORLD_HEIGHT
    && Number.isInteger(z) && z >= 0 && z < WORLD_SIZE;
}

function worldFromBlocks(seed: number, blocks: Uint8Array): VoxelWorld {
  return {
    seed,
    get(x, y, z) {
      if (!inWorld(x, y, z)) return Block.Air;
      return blocks[voxelIndex(WORLD_SIZE, x, y, z)] as Block;
    },
    set(x, y, z, block) {
      if (!inWorld(x, y, z) || y === 0 || !isBlock(block) || block === Block.Bedrock) return false;
      const index = voxelIndex(WORLD_SIZE, x, y, z);
      if (blocks[index] === block) return false;
      blocks[index] = block;
      return true;
    },
  };
}

// Local terrain is only a pre-login background. All gameplay uses a server snapshot.
export function createWorld(seed = DEFAULT_SEED): VoxelWorld {
  const worldSeed = Number.isSafeInteger(seed) ? seed >>> 0 : DEFAULT_SEED;
  return worldFromBlocks(worldSeed, generateTerrain(worldSeed, WORLD_SIZE, WORLD_HEIGHT));
}

export function readWorldSnapshot(seed: number, bytes: Uint8Array): VoxelWorld | null {
  if (bytes.length !== WORLD_VOLUME) return null;
  const floorSize = WORLD_SIZE * WORLD_SIZE;
  for (const [index, block] of bytes.entries()) {
    if (!isBlock(block) || (block === Block.Bedrock) !== (index < floorSize)) return null;
  }
  return worldFromBlocks(seed, bytes.slice());
}
