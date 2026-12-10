import { decodePhrase, HAVA_A, HAVA_B, HAVA_C, HAVA_PITCH, havaEndingBar, type HavaChord } from './tunes';

export type HavaMelodyEvent = { beat: number; kind: 'melody'; note: number; duration: number };
export type HavaEvent = HavaMelodyEvent
  | { beat: number; kind: 'pulse'; chord: HavaChord; accent: number }
  | { beat: number; kind: 'hat' };

const bars = [...[HAVA_A, HAVA_B].flatMap(section => [
  ...section, havaEndingBar(false), ...section, havaEndingBar(true),
]), ...HAVA_C, ...HAVA_C];

function arrange(): HavaEvent[] {
  const events: HavaEvent[] = [];
  bars.forEach(([chord, phrase], index) => {
    let offset = 0;
    for (const { midi, beats } of decodePhrase(phrase, HAVA_PITCH)) {
      if (midi !== null) events.push({ beat: index * 4 + offset, kind: 'melody', note: midi, duration: beats });
      offset += beats;
    }
    for (let beat = 0; beat < 4; beat++) {
      events.push({ beat: index * 4 + beat, kind: 'pulse', chord, accent: beat });
      events.push({ beat: index * 4 + beat + 0.5, kind: 'hat' });
    }
  });
  return events.sort((a, b) => a.beat - b.beat);
}

export const HAVA_LENGTH = bars.length * 4;
export const HAVA_EVENTS: readonly HavaEvent[] = arrange();
