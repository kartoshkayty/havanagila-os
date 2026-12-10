import { HAVA_BPM } from './tunes';

export const DASH_TRACKS = Object.freeze([
  Object.freeze({ id: 'hava', title: 'Хава Нагила', bpm: HAVA_BPM }),
  Object.freeze({ id: 'maoz', title: 'Маоз Цур', bpm: 120 }),
] as const);
export type DashTrack = (typeof DASH_TRACKS)[number];
export type DashTrackId = DashTrack['id'];

export function getDashTrack(id: string): DashTrack | null {
  return DASH_TRACKS.find(item => item.id === id) ?? null;
}
