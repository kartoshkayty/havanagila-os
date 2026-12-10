type AudioContextWindow = Window & { webkitAudioContext?: typeof AudioContext };

export function openAudioContext(options?: AudioContextOptions): AudioContext {
  const Constructor = globalThis.AudioContext ?? (typeof window !== 'undefined'
    ? (window as AudioContextWindow).webkitAudioContext
    : undefined);
  if (!Constructor) throw new Error('Web Audio is not supported in this browser.');
  return options ? new Constructor(options) : new Constructor();
}

export function midiFrequency(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

export function createNoiseBuffer(
  context: AudioContext,
  duration: number,
  seed: number,
  nextSeed: (seed: number) => number,
): AudioBuffer {
  const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * duration), context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    seed = nextSeed(seed);
    data[i] = (seed >>> 0) / 2147483648 - 1;
  }
  return buffer;
}

export function notifyAudioListener<T>(callback: ((value: T) => void) | undefined, value: T): void {
  try { callback?.(value); } catch { /* UI callbacks must not interrupt audio scheduling. */ }
}

export function disconnectAudioNode(node: AudioNode): void {
  try { node.disconnect(); } catch { /* Already detached. */ }
}

export function audioErrorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}
