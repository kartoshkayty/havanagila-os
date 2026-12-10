import { clamp } from '../shared/math';
import { DASH_SCORES, type DashScoreEvent } from './dash-score';
import { getDashTrack, type DashTrackId } from './dash-tracks';
import { audioErrorMessage, createNoiseBuffer, disconnectAudioNode, midiFrequency, notifyAudioListener, openAudioContext } from './web-audio';

export { DASH_TRACKS, getDashTrack, type DashTrack, type DashTrackId } from './dash-tracks';

export interface DashSoundState {
  playing: boolean;
  trackId: DashTrackId | null;
  position: number;
  bpm: number;
  volume: number;
  contextState: AudioContextState | 'uninitialized';
  error: string | null;
}

export interface DashSound {
  play(id: string, offsetSeconds?: number): Promise<boolean>;
  pause(): void;
  stop(): void;
  getPosition(): number;
  getState(): DashSoundState;
  setVolume(value: number): void;
  destroy(): void;
}

interface DashSoundOptions {
  onState?: (state: DashSoundState) => void;
}

interface Output {
  context: AudioContext;
  master: GainNode;
  compressor: DynamicsCompressorNode;
  noise: AudioBuffer;
}

interface Voice {
  source: AudioBufferSourceNode | OscillatorNode;
  gain: GainNode;
  filter: BiquadFilterNode | null;
}

type EnvelopePoint = readonly [time: number, gain: number];
const lead = 0.035;
const lookahead = 0.16;

// Seeking evaluates this piecewise-linear envelope at the elapsed note time.
function envelope(event: DashScoreEvent): readonly [EnvelopePoint, EnvelopePoint, EnvelopePoint, EnvelopePoint] {
  const attack = Math.min(0.009, event.duration * 0.12);
  if (event.kind === 'hat' || event.kind === 'kick') {
    return [[0, 0], [attack, event.level], [event.duration * 0.35, event.level * 0.28], [event.duration, 0]];
  }
  const release = Math.min(0.06, event.duration * 0.25);
  return [[0, 0], [attack, event.level], [event.duration - release, event.level * 0.74], [event.duration, 0]];
}

function disconnectVoice({ source, gain, filter }: Voice): void {
  disconnectAudioNode(source);
  disconnectAudioNode(gain);
  if (filter) disconnectAudioNode(filter);
}

// Position is unbounded musical seconds. Resuming restores in-progress notes
// and envelopes; oscillator carrier phase is restarted rather than sampled.
export function createDashSound({ onState }: DashSoundOptions = {}): DashSound {
  let output: Output | null = null;
  let playing = false;
  let trackId: DashTrackId | null = null;
  let position = 0;
  let origin = 0;
  let volume = 0.28;
  let error: string | null = null;
  let destroyed = false;
  let generation = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  const voices = new Set<Voice>();
  const scheduled = new Map<string, number>();

  function getPosition(): number {
    return playing && output ? Math.max(position, output.context.currentTime - origin) : position;
  }

  function getState(): DashSoundState {
    const contextState = output?.context.state ?? 'uninitialized';
    return {
      playing: playing && contextState === 'running',
      trackId,
      position: getPosition(),
      bpm: trackId ? getDashTrack(trackId)?.bpm ?? 0 : 0,
      volume,
      contextState,
      error,
    };
  }

  function notify(): void {
    notifyAudioListener(onState, getState());
  }

  function freeze(): void {
    position = getPosition();
    playing = false;
    if (timer !== null) { clearInterval(timer); timer = null; }
    const now = output?.context.currentTime ?? 0;
    for (const voice of voices) {
      voice.source.onended = null;
      try { voice.gain.gain.cancelScheduledValues(now); voice.gain.gain.setValueAtTime(0, now); } catch { /* Closed. */ }
      try { voice.source.stop(); } catch { /* Ended or never started. */ }
      disconnectVoice(voice);
    }
    voices.clear();
    scheduled.clear();
  }

  function fail(problem: unknown): false {
    freeze();
    error = audioErrorMessage(problem || 'Audio unavailable');
    notify();
    return false;
  }

  function initialize(): Output {
    if (output) return output;
    const context = openAudioContext({ latencyHint: 'interactive' });
    try {
      const master = context.createGain();
      master.gain.value = volume;
      const compressor = context.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 15;
      compressor.ratio.value = 5;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.12;
      master.connect(compressor);
      compressor.connect(context.destination);
      const noise = createNoiseBuffer(context, 0.15, 0x2468ace, seed => {
        seed ^= seed << 13;
        seed ^= seed >>> 17;
        return seed ^ (seed << 5);
      });
      context.onstatechange = () => {
        if (destroyed) return;
        if (context.state === 'closed' && playing) fail(new Error('Audio context was closed.'));
        else notify();
      };
      output = { context, master, compressor, noise };
      return output;
    } catch (problem) {
      try { void context.close().catch(() => {}); } catch { /* Already unavailable. */ }
      throw problem;
    }
  }

  function voiceAt({ context, master, noise }: Output, event: DashScoreEvent, absoluteStart: number, now: number): void {
    const when = Math.max(context.currentTime, origin + Math.max(absoluteStart, now));
    const elapsed = Math.max(0, when - (origin + absoluteStart));
    const remaining = event.duration - elapsed;
    if (remaining <= 0.001) return;
    const source = event.kind === 'hat' ? context.createBufferSource() : context.createOscillator();
    const gain = context.createGain();
    const voice: Voice = { source, gain, filter: null };
    voices.add(voice); // Register before setup so any partial failure can be silenced.
    if ('buffer' in source) {
      source.buffer = noise;
      voice.filter = context.createBiquadFilter();
      voice.filter.type = 'highpass';
      voice.filter.frequency.value = 6500;
      source.connect(voice.filter);
      voice.filter.connect(gain);
    } else {
      source.type = event.kind === 'melody' ? 'triangle' : 'sine';
      if (event.kind === 'kick') {
        const endFrequency = 48 + 112 * Math.exp(-event.duration * 32);
        const initial = 160 * Math.pow(endFrequency / 160, elapsed / event.duration);
        source.frequency.setValueAtTime(initial, when);
        source.frequency.exponentialRampToValueAtTime(endFrequency, when + remaining);
      } else {
        source.frequency.setValueAtTime(midiFrequency(event.midi), when);
      }
      source.connect(gain);
    }
    gain.connect(master);
    const points = envelope(event);
    let amplitude = 0;
    let previous = points[0];
    for (const point of points.slice(1)) {
      const [endTime, endGain] = point;
      if (elapsed <= endTime) {
        const [startTime, startGain] = previous;
        amplitude = startGain + (endGain - startGain) * (elapsed - startTime) / (endTime - startTime);
        break;
      }
      previous = point;
    }
    // A tiny de-click ramp on mid-note seeks leaves the rhythm and end time unchanged.
    gain.gain.setValueAtTime(elapsed > 0.002 ? 0 : amplitude, when);
    const fade = elapsed > 0.002 ? Math.min(0.004, remaining * 0.2) : 0;
    if (fade) gain.gain.linearRampToValueAtTime(amplitude, when + fade);
    for (const [at, level] of points) {
      if (at > elapsed + fade) gain.gain.linearRampToValueAtTime(level, when + at - elapsed);
    }
    source.onended = () => { voices.delete(voice); disconnectVoice(voice); };
    if ('buffer' in source) source.start(when, elapsed);
    else source.start(when);
    source.stop(when + remaining);
  }

  function pump(token: number): void {
    if (!playing || token !== generation || !trackId || output?.context.state !== 'running') return;
    const graph = output;
    try {
      const score = DASH_SCORES[trackId];
      const now = getPosition();
      const horizon = now + lookahead;
      for (const [key, end] of scheduled) if (end < now - 1) scheduled.delete(key);
      // Scan intersecting notes, not just onsets: resume sustains without duplicating voices.
      for (let cycle = Math.max(0, Math.floor(now / score.length) - 1); cycle <= Math.floor(horizon / score.length); cycle++) {
        score.events.forEach((event, index) => {
          const start = cycle * score.length + event.start;
          const end = start + event.duration;
          if (start >= horizon || end <= now) return;
          const key = `${cycle}:${index}`;
          if (scheduled.has(key)) return;
          scheduled.set(key, end);
          voiceAt(graph, event, start, now);
        });
      }
    } catch (problem) { fail(problem); }
  }

  async function play(id: string, offsetSeconds = 0): Promise<boolean> {
    const token = ++generation;
    try {
      freeze();
      if (destroyed) return fail(new Error('Audio player has been destroyed.'));
      const track = getDashTrack(id);
      if (!track) return fail(new Error(`Unknown audio track: ${id}`));
      if (!Number.isFinite(offsetSeconds) || offsetSeconds < 0) {
        return fail(new Error('Audio offset must be a finite non-negative number.'));
      }
      trackId = track.id;
      position = offsetSeconds;
      error = null;
      const { context } = initialize();
      const readState = () => context.state;
      if (readState() === 'closed') return fail(new Error('Audio context is closed.'));
      // Initiate resume() directly from the explicit user gesture.
      if (readState() !== 'running') {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            context.resume(),
            new Promise<never>((_, reject) => {
              timeout = setTimeout(() => reject(new Error('Audio is blocked; press Play again to enable sound.')), 2500);
            }),
          ]);
        } finally { clearTimeout(timeout); }
      }
      if (token !== generation || destroyed) return false;
      if (readState() !== 'running') return fail(new Error('Audio is suspended; press Play again.'));
      origin = context.currentTime + lead - position;
      playing = true;
      pump(token);
      if (!playing) return false;
      timer = setInterval(() => pump(token), 25);
      notify();
      return true;
    } catch (problem) {
      if (token !== generation || destroyed) return false;
      return fail(problem);
    }
  }

  function pause(): void { ++generation; freeze(); notify(); }
  function stop(): void { ++generation; freeze(); position = 0; error = null; notify(); }

  function setVolume(value: number): void {
    if (!Number.isFinite(value)) return;
    volume = clamp(value, 0, 1);
    try {
      if (output && output.context.state !== 'closed') {
        output.master.gain.setTargetAtTime(volume, output.context.currentTime, 0.015);
      }
    } catch (problem) { fail(problem); return; }
    notify();
  }

  function destroy(): void {
    if (destroyed) return;
    ++generation;
    freeze();
    position = 0;
    destroyed = true;
    if (output) {
      output.context.onstatechange = null;
      disconnectAudioNode(output.master);
      disconnectAudioNode(output.compressor);
      try { void output.context.close().catch(() => {}); } catch { /* Already closed. */ }
    }
    notify();
  }

  return { play, pause, stop, getPosition, getState, setVolume, destroy };
}
