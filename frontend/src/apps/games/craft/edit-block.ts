import { Block, type PlaceableBlock } from './blocks';
import { intersectsPlayer, lookDirection, playerCamera, type PlayerState } from './player';
import { traceVoxels } from './raycast';
import { inWorld, type VoxelWorld } from './world';

export const BUILD_REACH = 6;

export function targetBlock(world: VoxelWorld, player: PlayerState) {
  const camera = playerCamera(player);
  return traceVoxels(world, camera, lookDirection(camera), BUILD_REACH);
}

// An edit request is only a proposal. The server broadcasts the committed value.
export function planPlacement(world: VoxelWorld, player: PlayerState, selected: PlaceableBlock) {
  const target = targetBlock(world, player);
  if (!target) return null;
  const { normal } = target;
  let { x, y, z } = target;
  if (!normal.x && !normal.y && !normal.z) return null;
  x += normal.x; y += normal.y; z += normal.z;
  if (!inWorld(x, y, z) || world.get(x, y, z) !== Block.Air || intersectsPlayer(player, x, y, z)) return null;
  return { x, y, z, block: selected, expected: Block.Air };
}
