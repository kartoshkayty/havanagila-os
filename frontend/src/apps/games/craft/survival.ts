import type { SurvivalState } from '../../../protocol/craft_pb';
import { Block, isPlaceableBlock, type PlaceableBlock } from './blocks';

export const MAX_HP = 20;
export const MAX_STACK = 64;
export const HOTBAR_SLOTS = 7;
export const CROWBAR_SLOT = HOTBAR_SLOTS;

export type Stack = { readonly block: PlaceableBlock; readonly count: number };
export type Survival = { readonly hp: number; readonly slots: readonly (Stack | null)[] };

export function readSurvival(value: SurvivalState | undefined): Survival | null {
  if (!value || !Number.isInteger(value.hp) || value.hp < 0 || value.hp > MAX_HP ||
      value.slots.length !== HOTBAR_SLOTS) return null;
  const slots: (Stack | null)[] = [];
  for (const slot of value.slots) {
    if (!slot) return null;
    const { block, count } = slot;
    if (block === Block.Air && count === 0) slots.push(null);
    else if (isPlaceableBlock(block) && Number.isInteger(count) && count >= 1 && count <= MAX_STACK) slots.push({ block, count });
    else return null;
  }
  return { hp: value.hp, slots };
}
