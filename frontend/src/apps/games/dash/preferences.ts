import { clamp } from '../../../shared/math';
import type { DashLevelId } from './levels';

const STORAGE_KEY = 'havanagila.havana-dash.v1';

export type DashSkin = 'star' | 'bibi';
export type DashBest = Record<DashLevelId, number>;

export interface DashPreferences {
  best: DashBest;
  skin: DashSkin;
  volume: number;
  level: DashLevelId;
}

function readRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

export function loadDashPreferences(win: Window): DashPreferences {
  let data: unknown;
  try { data = JSON.parse(win.localStorage.getItem(STORAGE_KEY) || '{}'); } catch { /* Keep the defaults. */ }
  const saved = readRecord(data);
  const best = readRecord(saved.best);
  return {
    best: { hava: clamp(Number(best.hava) || 0, 0, 100), maoz: clamp(Number(best.maoz) || 0, 0, 100) },
    skin: saved.skin === 'bibi' ? 'bibi' : 'star',
    volume: typeof saved.volume === 'number' && Number.isFinite(saved.volume) ? clamp(saved.volume, 0, 1) : 0.5,
    level: saved.level === 'maoz' ? 'maoz' : 'hava',
  };
}

export function saveDashPreferences(win: Window, preferences: DashPreferences): void {
  try { win.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences)); } catch { /* Memory best still works. */ }
}
