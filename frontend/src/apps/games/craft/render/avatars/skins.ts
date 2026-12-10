import { fallbackPixels } from './fallback';
import type { SkinLayout } from './mesh';

const NON_MINECRAFT_CHARACTER = /[^A-Za-z0-9_]/;
const MAX_TEXTURES = 96;
const MAX_LOADING = 4;
const MAX_PNG_BYTES = 128 * 1024;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const TIMEOUT = 9_000;
const TEMPORARY_TTL = 30_000;
const MISSING_TTL = 5 * 60_000;
const LOADED_TTL = 30 * 60_000;
const IDLE_TTL = 90_000;
const SWEEP_INTERVAL = 15_000;

interface Skin {
  texture: WebGLTexture;
  layout: SkinLayout;
}

interface CachedSkin extends Skin { etag: string | null; }
interface Entry {
  nickname: string;
  skin: CachedSkin | null;
  lastUsed: number;
  retryAt: number;
  controller: AbortController | null;
}

function createTexture(gl: WebGLRenderingContext, upload: () => void): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) throw new Error('Havana Craft could not allocate an avatar texture.');
  try {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    upload();
    if (gl.getError() !== gl.NO_ERROR) throw new Error('Havana Craft could not upload an avatar texture.');
    return texture;
  } catch (error) {
    gl.deleteTexture(texture);
    throw error;
  }
}

async function readSkin(response: Response): Promise<{ blob: Blob; layout: SkinLayout }> {
  if (response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'image/png' ||
      Number(response.headers.get('Content-Length')) > MAX_PNG_BYTES || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new Error('Invalid skin response');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > MAX_PNG_BYTES) {
        void reader.cancel().catch(() => {});
        throw new Error('Oversized skin response');
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const blob = new Blob(chunks, { type: 'image/png' });
  // Check the signature and IHDR dimensions before handing bytes to a decoder.
  const header = new DataView(await blob.slice(0, 24).arrayBuffer());
  if (header.byteLength !== 24 || PNG_SIGNATURE.some((value, i) => header.getUint8(i) !== value) ||
      header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452 || header.getUint32(16) !== 64) {
    throw new Error('Invalid skin PNG header');
  }
  const height = header.getUint32(20);
  if (height !== 32 && height !== 64) throw new Error('Unsupported skin size');
  const layout = height === 32 ? 'legacy' : response.headers.get('X-Skin-Model') === 'slim' ? 'slim' : 'classic';
  return { blob, layout };
}

function loadedTTL(response: Response): number {
  const seconds = response.headers.get('Cache-Control')?.match(/(?:^|,)\s*max-age=(\d+)/i)?.[1];
  return seconds === undefined ? LOADED_TTL : Math.min(LOADED_TTL, Math.max(TEMPORARY_TTL, Number(seconds) * 1000));
}

export function createSkinCache(gl: WebGLRenderingContext) {
  const fallback: Skin = {
    texture: createTexture(gl, () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 64, 64, 0, gl.RGBA, gl.UNSIGNED_BYTE, fallbackPixels())),
    layout: 'classic',
  };
  const entries = new Map<string, Entry>();
  let loading = 0;
  let lastSweep = 0;
  let disposed = false;

  function remove(key: string, entry: Entry): void {
    if (entry.skin) gl.deleteTexture(entry.skin.texture);
    entry.controller?.abort();
    entries.delete(key);
  }

  function prune(now: number): void {
    if (now - lastSweep < SWEEP_INTERVAL) return;
    lastSweep = now;
    for (const [key, entry] of entries) {
      if (now - entry.lastUsed > IDLE_TTL) remove(key, entry);
    }
  }

  function evictOldest(): boolean {
    let oldest: [string, Entry] | undefined;
    for (const item of entries) {
      if (!item[1].controller && (!oldest || item[1].lastUsed < oldest[1].lastUsed)) oldest = item;
    }
    if (!oldest) return false;
    remove(...oldest);
    return true;
  }

  async function load(entry: Entry): Promise<void> {
    const controller = new AbortController();
    entry.controller = controller;
    loading += 1;
    const timeout = setTimeout(() => controller.abort(), TIMEOUT);
    const { signal } = controller;
    try {
      const response = await fetch(`/api/skin/${encodeURIComponent(entry.nickname)}.png`, {
        mode: 'same-origin', redirect: 'error', signal,
      });
      if (signal.aborted || disposed) return;
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 404) {
          if (entry.skin) gl.deleteTexture(entry.skin.texture);
          entry.skin = null;
          entry.retryAt = performance.now() + MISSING_TTL;
        } else {
          const seconds = Number(response.headers.get('Retry-After'));
          const retry = seconds > 0 ? Math.min(MISSING_TTL, Math.max(2_000, seconds * 1000)) : TEMPORARY_TTL;
          entry.retryAt = performance.now() + retry;
        }
        return;
      }
      const etag = response.headers.get('ETag');
      if (etag !== null && entry.skin?.etag === etag) {
        void response.body?.cancel().catch(() => {});
        entry.retryAt = performance.now() + loadedTTL(response);
        return;
      }
      const { blob, layout } = await readSkin(response);
      if (signal.aborted || disposed) return;
      const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      try {
        if (signal.aborted || disposed || gl.isContextLost()) return;
        const texture = createTexture(gl, () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap));
        if (entry.skin) gl.deleteTexture(entry.skin.texture);
        entry.skin = { texture, layout, etag };
        entry.retryAt = performance.now() + loadedTTL(response);
      } finally {
        bitmap.close();
      }
    } catch {
      // Keep an existing texture on temporary failure, otherwise draw the
      // built-in explorer until the next bounded retry.
      entry.retryAt = performance.now() + TEMPORARY_TTL;
    } finally {
      clearTimeout(timeout);
      entry.controller = null;
      loading -= 1;
    }
  }

  return {
    get(nickname: string, now: number): Skin {
      if (nickname.length < 3 || nickname.length > 16 || NON_MINECRAFT_CHARACTER.test(nickname)) return fallback;
      const key = nickname.toLowerCase();
      let entry = entries.get(key);
      if (!entry) {
        if (entries.size >= MAX_TEXTURES && !evictOldest()) return fallback;
        entry = { nickname, skin: null, lastUsed: now, retryAt: 0, controller: null };
        entries.set(key, entry);
      }
      entry.lastUsed = now;
      if (!entry.controller && loading < MAX_LOADING && now >= entry.retryAt) void load(entry);
      return entry.skin ?? fallback;
    },
    prune,
    dispose(): void {
      disposed = true;
      for (const [key, entry] of entries) remove(key, entry);
      gl.deleteTexture(fallback.texture);
    },
  };
}
