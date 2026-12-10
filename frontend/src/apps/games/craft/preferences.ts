import { readStorage, writeStorage } from '../../../shared/storage';
import { isPlaceableBlock } from './blocks';
import { CROWBAR_SLOT } from './survival';

const nicknameKey = 'havanagila.craft.nickname.v1';
const materialKey = 'havanagila.craft.material.v1';
const slotKey = 'havanagila.craft.slot.v1';
const fovKey = 'havanagila.craft.fov.v1';
export const MIN_FOV = 10;
export const MAX_FOV = 240;
export const DEFAULT_FOV = 90;
export const nicknamePattern = '[A-Za-z0-9_]{3,16}';
const validNickname = new RegExp(`^${nicknamePattern}$`);

export function isNickname(value: string): boolean {
  return validNickname.test(value);
}

export function readNickname(): string {
  const nickname = readStorage(nicknameKey) ?? '';
  return isNickname(nickname) ? nickname : '';
}

export function rememberNickname(nickname: string): void {
  writeStorage(nicknameKey, nickname);
}

export function readSlot(): number {
  const raw = readStorage(slotKey);
  const slot = raw?.trim() ? Number(raw) : NaN;
  if (Number.isInteger(slot) && slot >= 0 && slot <= CROWBAR_SLOT) return slot;
  const material = Number(readStorage(materialKey));
  return isPlaceableBlock(material) ? material - 1 : 0;
}

export function rememberSlot(slot: number): void {
  writeStorage(slotKey, String(slot));
}

export function normalizeFov(value: number): number {
  return Number.isFinite(value) ? Math.max(MIN_FOV, Math.min(MAX_FOV, Math.round(value))) : DEFAULT_FOV;
}

export function readFov(): number {
  const raw = readStorage(fovKey);
  return raw?.trim() ? normalizeFov(Number(raw)) : DEFAULT_FOV;
}

export function rememberFov(fov: number): void {
  writeStorage(fovKey, String(normalizeFov(fov)));
}
