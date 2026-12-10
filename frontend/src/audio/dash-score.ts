import { DASH_TRACKS } from './dash-tracks';
import {
  decodePhrase, HAVA_A, HAVA_B, HAVA_C, HAVA_CHORDS, HAVA_PITCH, havaEndingBar,
  type Bar, type ChordNotes, type PitchMap,
} from './tunes';

const HARMONY = {
  ...HAVA_CHORDS,
  A: [45, 52, 57, 61, 64],
  B: [47, 54, 59, 63, 66],
  Fs: [42, 49, 57, 61, 66],
} as const satisfies Record<string, ChordNotes>;
type Chord = keyof typeof HARMONY;

const HAVA = [...HAVA_A, havaEndingBar(true), ...HAVA_B, havaEndingBar(true), ...HAVA_C];

// Maoz Tzur: top voice of the ABC score (X:1, T:Maoz Tsur, M:C, L:1/8, K:E).
// https://abcnotation.com/tunePage?a=trillian.mit.edu/~jc/music/abc/hymn/Maoz_Tsur_Ew/0000
// Lowercase b is B4, uppercase B is B3, and z is a rest.
const MAOZ_PITCH = { B: 59, D: 63, E: 64, F: 66, G: 68, A: 69, b: 71, c: 73, d: 75, e: 76 };
const MAOZ: readonly Bar<Chord>[] = [
  ['E', 'E:1 B:1 E:1 A:1'], ['E', 'G:1 F:1 E:1 z:1'],
  ['A', 'b:1 c:1 F:1 A:1'], ['E', 'G:1 F:1 E:1 z:1'],
  ['E', 'E:1 B:1 E:1 A:1'], ['E', 'G:1 F:1 E:1 z:1'],
  ['Fs', 'b:1 c:1 F:1 A:1'], ['E', 'G:1 F:1 E:1 z:1'],
  ['E', 'b:1.5 b:.5 c:1 d:1'], ['E', 'e:2 b:1 z:1'],
  ['A', 'e:1 d:1 c:1 b:1'], ['B', 'b:.5 A:.5 G:.5 A:.5 F:1 z:1'],
  ['E', 'G:1.5 A:.5 b:2'], ['Fs', 'F:1.5 G:.5 A:1.5 A:.5'],
  ['A', 'G:1 D:1 E:1 A:1'], ['E', 'G:1 F:1 E:2'],
];

type DashNoteKind = 'melody' | 'bass' | 'kick' | 'chord' | 'hat';
export interface DashScoreEvent {
  start: number;
  duration: number;
  kind: DashNoteKind;
  midi: number;
  level: number;
}

function arrange(bars: readonly Bar<Chord>[], pitches: PitchMap, bpm: number) {
  const secondsPerBeat = 60 / bpm;
  const events: DashScoreEvent[] = [];
  function add(beat: number, beats: number, kind: DashNoteKind, midi: number, level: number): void {
    events.push({ start: beat * secondsPerBeat, duration: beats * secondsPerBeat, kind, midi, level });
  }
  bars.forEach(([chord, phrase], bar) => {
    let beat = bar * 4;
    for (const { midi, beats } of decodePhrase(phrase, pitches)) {
      if (midi !== null) add(beat, beats * 0.94, 'melody', midi, 0.20);
      beat += beats;
    }
    const [bass, fifth, ...tones] = HARMONY[chord];
    for (let step = 0; step < 4; step++) {
      const time = bar * 4 + step;
      add(time, 0.72, 'bass', step % 2 ? fifth : bass, 0.17);
      add(time, 0.34, 'kick', 0, step % 2 ? 0.13 : 0.22);
      // Light offbeat chord plucks, original accompaniment.
      if (step % 2) tones.forEach(midi => add(time + 0.5, 0.36, 'chord', midi, 0.035));
      add(time, 0.09, 'hat', 0, 0.033);
      add(time + 0.5, 0.12, 'hat', 0, 0.047);
    }
  });
  events.sort((a, b) => a.start - b.start);
  return { events, length: bars.length * 4 * secondsPerBeat };
}

export const DASH_SCORES = {
  hava: arrange(HAVA, HAVA_PITCH, DASH_TRACKS[0].bpm),
  maoz: arrange(MAOZ, MAOZ_PITCH, DASH_TRACKS[1].bpm),
};
