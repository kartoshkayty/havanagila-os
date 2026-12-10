/* Traditional melodies with newly synthesized accompaniment, no recordings.
 * Hava Nagila pitch/rhythm reference (E Freygish; G means G-sharp):
 * https://abcnotation.com/tunePage?a=www.tousauxbalkans.net/abc/Havah%20nagilah/0000
 * https://www.tousauxbalkans.net/Havah_nagilah
 */

export type Bar<Chord extends string> = readonly [chord: Chord, melody: string];
export type ChordNotes = readonly [bass: number, fifth: number, ...tones: number[]];
export type PitchMap = Readonly<Partial<Record<string, number>>>;

export const HAVA_BPM = 132;
export const HAVA_PITCH = { D: 62, E: 64, F: 65, G: 68, A: 69, B: 71, c: 72, d: 74, e: 76 };
export const HAVA_CHORDS = {
  E: [40, 47, 56, 59, 64],
  Am: [45, 52, 57, 60, 64],
  Dm: [38, 45, 57, 62, 65],
} as const satisfies Record<string, ChordNotes>;
export type HavaChord = keyof typeof HAVA_CHORDS;

// Each entry is one bar of 4/4. The two players share the melody, not the arrangement.
export const HAVA_A: readonly Bar<HavaChord>[] = [
  ['E', 'E:1 E:1.5 G:.5 F:.5 E:.5'],
  ['E', 'G:1 G:1.5 B:.5 A:.5 G:.5'],
  ['Am', 'A:1 A:1.5 c:.5 B:.5 A:.5'],
];
export const HAVA_B: readonly Bar<HavaChord>[] = [
  ['E', 'G:.5 G:1 F:.5 E:.5 E:.5 E:1'],
  ['Dm', 'F:.5 F:1 E:.5 D:.5 D:.5 D:1'],
  ['Dm', 'D:1 F:.75 E:.25 D:.5 D:.5 A:1'],
];
export const HAVA_C: readonly Bar<HavaChord>[] = [
  ['Am', 'A:2 A:2'],
  ['Am', 'A:1 A:1 A:1 A:1'],
  ['Am', 'A:.5 A:.5 c:.75 B:.25 A:.5 c:.5 B:.5 A:.5'],
  ['Am', 'A:.5 A:.5 c:.75 B:.25 A:.5 c:.5 B:.5 A:.5'],
  ['E', 'B:.5 B:.5 d:.75 c:.25 B:.5 d:.5 c:.5 B:.5'],
  ['E', 'B:.5 B:.5 d:.75 c:.25 B:.5 d:.5 c:.5 B:.5'],
  ['E', 'B:.5 B:.5 e:1 B:.5 B:.5 E:1'],
  ['Am', 'E:.5 E:.5 c:.25 B:.25 A:.25 G:.25 A:2'],
];

export function havaEndingBar(resolves: boolean): Bar<HavaChord> {
  return ['E', `G:1 F:.25 E:.25 F:.5 ${resolves ? 'E:2' : 'G:2'}`];
}

export function decodePhrase(phrase: string, pitches: PitchMap) {
  return phrase.split(' ').map(token => {
    const [pitch = '', length] = token.split(':');
    const beats = Number(length);
    const midi = pitch === 'z' ? null : pitches[pitch];
    if (midi === undefined || !Number.isFinite(beats) || beats <= 0) {
      throw new Error(`Invalid score note: ${token}`);
    }
    return { midi, beats };
  });
}
