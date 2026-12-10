import type { BlockChanged, Welcome } from '../../../../protocol/craft_pb';
import { Block, isBlock } from '../blocks';
import { inWorld, readWorldSnapshot, WORLD_HEIGHT, WORLD_SIZE, type VoxelWorld } from '../world';

export function acceptWorld(welcome: Welcome): VoxelWorld | null {
  if (welcome.sizeX !== WORLD_SIZE || welcome.sizeY !== WORLD_HEIGHT || welcome.sizeZ !== WORLD_SIZE) return null;
  return readWorldSnapshot(welcome.seed, welcome.blocks);
}

export function applyBlockChange(world: VoxelWorld, revision: number, event: BlockChanged): boolean {
  const { x, y, z, block } = event;
  return event.revision === ((revision + 1) >>> 0) && inWorld(x, y, z) && y > 0 &&
    isBlock(block) && block !== Block.Bedrock && world.set(x, y, z, block);
}
