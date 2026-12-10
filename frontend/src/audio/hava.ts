import { clamp } from '../shared/math';
import { HAVA_EVENTS, HAVA_LENGTH, type HavaEvent } from './hava-score';
import { HAVA_BPM, HAVA_CHORDS } from './tunes';
import { audioErrorMessage, createNoiseBuffer, disconnectAudioNode, midiFrequency, notifyAudioListener, openAudioContext } from './web-audio';

interface HavaBeat {
  beat: number;
  time: number;
  bpm: number;
}

export interface HavaPlayerState {
  playing: boolean;
  volume: number;
  bpm: number;
  beat: number;
  contextState: AudioContextState | 'unavailable';
  error: string | null;
}

interface HavaPlayerOptions {
  onState?: (state: HavaPlayerState) => void;
  onBeat?: (beat: HavaBeat) => void;
}

interface Voice {
  source: AudioScheduledSourceNode;
  nodes: readonly AudioNode[];
}

interface Output {
  context: AudioContext;
  master: GainNode;
  compressor: DynamicsCompressorNode;
  noise: AudioBuffer;
}

const secondsPerBeat = 60 / HAVA_BPM;
const lookahead = 0.18;

export function createHavaPlayer(options: HavaPlayerOptions = {}) {
  let context: AudioContext | null = null;
  let noise: AudioBuffer | null = null;
  let output: Output | null = null;
  let playing = false;
  let volume = 0.35;
  let generation = 0;
  let pending: Promise<boolean> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let frame: number | null = null;
  let origin = 0;
  let cursor = 0;
  let cycle = 0;
  let lastBeat = -1;
  let lastError: string | null = null;
  const voices = new Set<Voice>();

  function getBeatPosition(): number | null {
    return playing && context ? Math.max(0, (context.currentTime - origin) / secondsPerBeat) : null;
  }

  function getState(): HavaPlayerState {
    const position = getBeatPosition();
    return {
      playing,
      volume,
      bpm: HAVA_BPM,
      beat: position === null ? 0 : Math.floor(position),
      contextState: context?.state ?? 'unavailable',
      error: lastError,
    };
  }

  function report(): void {
    notifyAudioListener(options.onState, getState());
  }

  function clearAudio(): void {
    if (timer !== null) { clearInterval(timer); timer = null; }
    if (frame !== null) { cancelAnimationFrame(frame); frame = null; }
    for (const { source, nodes } of voices) {
      source.onended = null;
      try { source.stop(); } catch { /* Ended or never started. */ }
      nodes.forEach(disconnectAudioNode);
    }
    voices.clear();
    if (output) {
      disconnectAudioNode(output.master);
      disconnectAudioNode(output.compressor);
      output = null;
    }
  }

  function stop(): void {
    generation++;
    pending = null;
    playing = false;
    lastBeat = -1;
    clearAudio();
    report();
  }

  function fail(error: unknown, token: number): false {
    if (token !== generation) return false;
    playing = false;
    lastError = audioErrorMessage(error);
    clearAudio();
    report();
    return false;
  }

  function setVolume(value: number): void {
    if (!Number.isFinite(value)) return;
    volume = clamp(value, 0, 1);
    if (output) {
      try { output.master.gain.setTargetAtTime(volume * 0.7, output.context.currentTime, 0.025); }
      catch (error) { fail(error, generation); return; }
    }
    report();
  }

  function envelope(graph: Output, time: number, duration: number, peak: number, attack: number, release: number): GainNode {
    const gain = graph.context.createGain();
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(peak, time + attack);
    gain.gain.setValueAtTime(peak * 0.8, time + Math.max(attack, duration - release));
    gain.gain.linearRampToValueAtTime(0, time + duration);
    gain.connect(graph.master);
    return gain;
  }

  function register(source: AudioScheduledSourceNode, nodes: readonly AudioNode[], start: number, end: number): void {
    const voice = { source, nodes };
    // Register before starting, so even a partial Web Audio failure is cancellable.
    voices.add(voice);
    source.onended = () => { if (voices.delete(voice)) nodes.forEach(disconnectAudioNode); };
    source.start(start);
    source.stop(end);
  }

  function tone(graph: Output, note: number, time: number, duration: number, level: number, type: OscillatorType, detune = 0): void {
    const gain = envelope(graph, time, duration, level, 0.015, Math.min(0.07, duration * 0.25));
    const oscillator = graph.context.createOscillator();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(midiFrequency(note), time);
    oscillator.detune.setValueAtTime(detune, time);
    oscillator.connect(gain);
    register(oscillator, [oscillator, gain], time, time + duration + 0.01);
  }

  function percussion(graph: Output, time: number, strong: boolean): void {
    const duration = strong ? 0.11 : 0.045;
    const gain = envelope(graph, time, duration, strong ? 0.038 : 0.024, 0.002, duration - 0.003);
    const filter = graph.context.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = strong ? 1400 : 6500;
    const source = graph.context.createBufferSource();
    source.buffer = graph.noise;
    source.connect(filter);
    filter.connect(gain);
    register(source, [source, filter, gain], time, time + duration + 0.01);
  }

  function kick(graph: Output, time: number): void {
    const gain = envelope(graph, time, 0.14, 0.19, 0.004, 0.12);
    const source = graph.context.createOscillator();
    source.frequency.setValueAtTime(105, time);
    source.frequency.exponentialRampToValueAtTime(43, time + 0.12);
    source.connect(gain);
    register(source, [source, gain], time, time + 0.15);
  }

  function scheduleEvent(graph: Output, event: HavaEvent, time: number): void {
    if (event.kind === 'melody') {
      const duration = event.duration * secondsPerBeat * 0.92;
      // Rounded odd harmonics suggest clarinet; a quiet detuned reed adds air.
      tone(graph, event.note, time, duration, 0.18, 'triangle', -3);
      tone(graph, event.note, time, duration, 0.045, 'sine', 4);
      tone(graph, event.note + 19, time, duration, 0.018, 'sine');
    } else if (event.kind === 'hat') {
      percussion(graph, time, false);
    } else {
      const [bass, fifth, ...notes] = HAVA_CHORDS[event.chord];
      if (event.accent % 2 === 0) {
        tone(graph, event.accent === 0 ? bass : fifth, time, secondsPerBeat * 0.7, 0.20, 'triangle');
        kick(graph, time);
      } else {
        notes.forEach((note, index) => tone(graph, note, time, secondsPerBeat * 0.43, 0.038, 'triangle', index % 2 ? -5 : 5));
        percussion(graph, time, true);
      }
    }
  }

  function deliverBeat(token: number): void {
    if (token !== generation || !playing || context?.state !== 'running' || context.currentTime < origin) return;
    const beat = Math.floor((context.currentTime - origin) / secondsPerBeat);
    if (beat > lastBeat) {
      // Deliver audible beats, not the scheduler's lookahead or a backlog of stale beats.
      lastBeat = beat;
      notifyAudioListener(options.onBeat, { beat, time: origin + beat * secondsPerBeat, bpm: HAVA_BPM });
    }
  }

  function tick(token: number): void {
    if (token !== generation || !playing || !output) return;
    const graph = output;
    try {
      if (graph.context.state === 'closed') throw new Error('AudioContext was closed.');
      if (graph.context.state !== 'running') return;
      const now = graph.context.currentTime;
      // After a background-tab stall, seek rather than replay missed notes.
      const elapsedBeats = Math.max(0, (now - origin) / secondsPerBeat);
      const upcoming = HAVA_EVENTS[cursor];
      if (upcoming && cycle * HAVA_LENGTH + upcoming.beat < elapsedBeats - 0.5) {
        cycle = Math.floor(elapsedBeats / HAVA_LENGTH);
        cursor = HAVA_EVENTS.findIndex(event => event.beat >= elapsedBeats - cycle * HAVA_LENGTH);
        if (cursor < 0) { cursor = 0; cycle++; }
      }
      for (let event = HAVA_EVENTS[cursor]; event; event = HAVA_EVENTS[cursor]) {
        const time = origin + (cycle * HAVA_LENGTH + event.beat) * secondsPerBeat;
        if (time > now + lookahead) break;
        if (time >= now - 0.03) scheduleEvent(graph, event, Math.max(now, time));
        cursor++;
        if (cursor === HAVA_EVENTS.length) { cursor = 0; cycle++; }
      }
      deliverBeat(token);
    } catch (error) { fail(error, token); }
  }

  function animate(token: number): void {
    if (token !== generation || !playing) return;
    deliverBeat(token);
    if (token === generation && playing) frame = requestAnimationFrame(() => animate(token));
  }

  function getOrOpenContext(): AudioContext {
    if (context && context.state !== 'closed') return context;
    if (context) context.onstatechange = null;
    const opened = openAudioContext();
    context = opened;
    noise = null;
    opened.onstatechange = () => {
      if (opened !== context) return;
      if (opened.state === 'closed' && playing) fail(new Error('AudioContext was closed.'), generation);
      else report();
    };
    return opened;
  }

  function start(): Promise<boolean> {
    if (pending) return pending;
    if (playing) return Promise.resolve(true);
    const token = ++generation;
    lastError = null;
    let audioContext: AudioContext;
    let resumed: Promise<void>;
    try {
      // Context creation/resume happens synchronously within the user's gesture.
      audioContext = getOrOpenContext();
      resumed = audioContext.state === 'running' ? Promise.resolve() : audioContext.resume();
    } catch (error) { return Promise.resolve(fail(error, token)); }

    const attempt = resumed.then(() => {
      if (token !== generation) return false;
      if (audioContext.state !== 'running') throw new Error(`AudioContext could not start (${audioContext.state}).`);
      noise ??= createNoiseBuffer(audioContext, 0.2, 1729, seed => (1664525 * seed + 1013904223) >>> 0);
      const master = audioContext.createGain();
      const compressor = audioContext.createDynamicsCompressor();
      output = { context: audioContext, master, compressor, noise };
      master.gain.value = volume * 0.7;
      compressor.threshold.value = -18;
      compressor.knee.value = 14;
      compressor.ratio.value = 3;
      compressor.attack.value = 0.006;
      compressor.release.value = 0.15;
      master.connect(compressor);
      compressor.connect(audioContext.destination);
      origin = audioContext.currentTime + 0.04;
      cursor = 0;
      cycle = 0;
      lastBeat = -1;
      playing = true;
      tick(token);
      if (!playing || token !== generation) return false;
      timer = setInterval(() => tick(token), 25);
      if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(() => animate(token));
      report();
      return playing && token === generation;
    }).catch((error: unknown) => fail(error, token));
    pending = attempt;
    void attempt.then(() => { if (pending === attempt) pending = null; });
    return attempt;
  }

  return { start, stop, setVolume, getState, getBeatPosition };
}
