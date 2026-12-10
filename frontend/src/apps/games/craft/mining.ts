import { MineBlock_Phase, type MineBlock, type MiningProgress } from '../../../protocol/craft_pb';
import { isPlaceableBlock } from './blocks';
import type { VoxelHit } from './raycast';

type Target = Pick<MineBlock, 'x' | 'y' | 'z' | 'expected'>;
type Send = (id: number, phase: MineBlock_Phase, target?: Target) => boolean;

function sameTarget(a: Target | null, b: Target | null): boolean {
  return a === b || !!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z && a.expected === b.expected;
}

// Only the server sets the duration and commits the block. Tracking the target
// even after a rejection avoids resending attempts every rendering frame.
export function createMining(send: Send) {
  let held = false;
  let target: Target | null = null;
  let sequence = 0;
  let active: { id: number; timer: { start: number; duration: number } | null; finishing: boolean } | null = null;

  function resetTarget(): void {
    const previous = active;
    active = null;
    target = null;
    if (previous && !previous.finishing) send(previous.id, MineBlock_Phase.CANCEL);
  }

  function hold(next: boolean): void {
    held = next;
    if (!held) resetTarget();
  }

  function update(hit: VoxelHit | null, time: number): number | null {
    const next = held && hit && isPlaceableBlock(hit.block) ? { x: hit.x, y: hit.y, z: hit.z, expected: hit.block } : null;
    if (!sameTarget(target, next)) {
      resetTarget();
      target = next;
      if (next) {
        sequence = (sequence + 1) >>> 0 || 1;
        if (send(sequence, MineBlock_Phase.START, next)) active = { id: sequence, timer: null, finishing: false };
      }
    }
    if (!active) return null;
    if (!active.timer) return 0;
    const fraction = Math.max(0, Math.min(1, (time - active.timer.start) / active.timer.duration));
    if (fraction === 1 && !active.finishing) {
      active.finishing = true;
      send(active.id, MineBlock_Phase.FINISH);
    }
    return fraction;
  }

  function acknowledge({ attempt, durationMs }: MiningProgress, time: number): void {
    if (active?.id !== attempt) return;
    if (!durationMs) active = null;
    else active.timer ??= { start: time, duration: durationMs };
  }

  function invalidate(x: number, y: number, z: number): void {
    if (target?.x === x && target.y === y && target.z === z) resetTarget();
  }

  return { hold, update, acknowledge, invalidate, resetTarget };
}
