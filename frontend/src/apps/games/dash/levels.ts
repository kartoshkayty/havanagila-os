import { DASH_TRACKS, type DashTrack, type DashTrackId } from '../../../audio/dash-tracks';

export const DASH_PHYSICS = Object.freeze({
  width: 720,
  height: 400,
  ground: 322,
  playerX: 132,
  size: 34,
  speed: 240,
  gravity: 1900,
  jumpSpeed: 640,
  step: 1 / 240,
  maxFrame: 0.25,
});

export type DashLevelId = DashTrackId;
export type DashTheme = 'blue' | 'amber';

export interface DashObstacle {
  id: string;
  type: 'spike' | 'block';
  x: number;
  y: number;
  width: number;
  height: number;
  beat: number;
}

export interface DashLevel {
  readonly id: DashLevelId;
  readonly title: string;
  readonly bpm: number;
  readonly beats: number;
  readonly subtitle: string;
  readonly theme: DashTheme;
  readonly duration: number;
  readonly length: number;
  readonly obstacles: readonly Readonly<DashObstacle>[];
  readonly jumps: readonly number[];
}

type Encounter = readonly [beat: number, kind: 's' | 'ss' | 'b' | 't'];
const P = DASH_PHYSICS;

// Encounter beats mark the moment an obstacle reaches the cube's leading edge.
// Every encounter has a .16s lead-in jump. The widest group is 64px: its complete
// crossing (98/240=.4084s) fits inside the .6737s jump with >28px clearance.
// Encounters are >=2 beats apart; the cube returns to the floor between groups.
const charts: Record<DashLevelId, readonly Encounter[]> = {
  hava: [[6, 's'], [10, 's'], [14, 'b'], [18, 'ss'], [22, 's'], [26, 'b'], [30, 'ss'],
    [34, 's'], [38, 'b'], [42, 'ss'], [46, 'b'], [50, 'ss'], [54, 's'], [58, 'ss']],
  maoz: [[6, 'ss'], [9, 'b'], [12, 'ss'], [15, 't'], [18, 's'], [20, 'ss'], [23, 'b'],
    [26, 'ss'], [28, 's'], [31, 't'], [34, 'ss'], [36, 'b'], [39, 'ss'], [42, 't'],
    [44, 's'], [47, 'ss'], [50, 'b'], [52, 'ss'], [55, 't'], [58, 'ss'], [60, 'b'],
    [63, 'ss'], [66, 't'], [68, 'ss'], [71, 'b'], [74, 'ss']],
};

function makeLevel({ id, title, bpm }: DashTrack, beats: number, subtitle: string, theme: DashTheme): DashLevel {
  const beatSeconds = 60 / bpm;
  const obstacles: Readonly<DashObstacle>[] = [];
  charts[id].forEach(([beat, kind], index) => {
    const x = P.playerX + P.size + beat * beatSeconds * P.speed;
    if (kind === 's' || kind === 'ss') {
      for (let j = 0; j < (kind === 'ss' ? 2 : 1); j++) {
        obstacles.push(Object.freeze({ id: `${index}-${j}`, type: 'spike',
          x: x + j * 32, y: P.ground - 32, width: 32, height: 32, beat }));
      }
    } else {
      const height = kind === 't' ? 60 : 42;
      obstacles.push(Object.freeze({ id: `${index}-0`, type: 'block', x,
        y: P.ground - height, width: kind === 't' ? 44 : 54, height, beat }));
    }
  });
  return Object.freeze({
    id, title, bpm, beats, subtitle, theme,
    duration: beats * beatSeconds,
    length: beats * beatSeconds * P.speed,
    obstacles: Object.freeze(obstacles),
    jumps: Object.freeze(charts[id].map(([beat]) => beat * beatSeconds - 0.16)),
  });
}

const hava = makeLevel(DASH_TRACKS[0], 64, 'Первый полёт', 'blue');
const maoz = makeLevel(DASH_TRACKS[1], 80, 'Точный ритм', 'amber');

export const DASH_LEVELS = Object.freeze([hava, maoz] as const);
export const DASH_JUMP_GUIDES = Object.freeze({ hava: hava.jumps, maoz: maoz.jumps });

export function getLevel(id?: string): DashLevel {
  return id === 'maoz' ? maoz : hava;
}
