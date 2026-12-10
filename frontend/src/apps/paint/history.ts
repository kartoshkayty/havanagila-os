import { CANVAS_HEIGHT, CANVAS_WIDTH, whiteCanvas } from './drawing';

const HISTORY_LIMIT = 16;

interface Snapshot {
  pixels: ImageData;
  blank: boolean;
}

export function createPaintHistory(ctx: CanvasRenderingContext2D) {
  const past: Snapshot[] = [];
  const future: Snapshot[] = [];
  whiteCanvas(ctx);
  let current: Snapshot | null = { pixels: ctx.getImageData(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT), blank: true };

  function restore() {
    if (current) ctx.putImageData(current.pixels, 0, 0);
  }

  // Retain at most sixteen opaque raster states (35.2 MiB). An unfinished
  // gesture uses the current state as its rollback snapshot.
  function commit() {
    if (!current) return;
    const pixels = ctx.getImageData(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    const next = new Uint32Array(pixels.data.buffer);
    const previous = new Uint32Array(current.pixels.data.buffer);
    let changed = false;
    let blank = true;
    for (let index = 0; index < next.length; index++) {
      const pixel = next[index];
      if (pixel !== previous[index]) changed = true;
      if (pixel !== 0xffffffff) blank = false;
    }
    if (!changed) return;
    future.length = 0;
    past.push(current);
    if (past.length >= HISTORY_LIMIT) past.shift();
    current = { pixels, blank };
  }

  function travel(direction: -1 | 1): boolean {
    if (!current) return false;
    const from = direction < 0 ? past : future;
    const to = direction < 0 ? future : past;
    const next = from.pop();
    if (!next) return false;
    to.push(current);
    current = next;
    restore();
    return true;
  }

  function destroy() {
    past.length = 0;
    future.length = 0;
    current = null;
  }

  return {
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
    get blank() { return current?.blank ?? true; },
    restore,
    commit,
    travel,
    destroy,
  };
}
