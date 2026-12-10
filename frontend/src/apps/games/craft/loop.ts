import { clamp } from '../../../shared/math';

export type TickDriver = 'frame' | 'timer';

// Rendering waits for the browser, but an airborne online player still needs to
// land when the game window is minimized or the tab is not drawing frames.
export function createCraftLoop(driver: () => TickDriver | null, step: (time: number, seconds: number) => void) {
  let pending: { driver: TickDriver; id: number } | null = null;
  let previous: number | null = null;
  let ticking = false;

  function sync(): void {
    if (ticking) return;
    const next = driver();
    if (pending && pending.driver !== next) {
      if (pending.driver === 'frame') cancelAnimationFrame(pending.id);
      else window.clearTimeout(pending.id);
      pending = null;
    }
    if (!next) { previous = null; return; }
    if (pending) return;
    previous ??= performance.now();
    const id = next === 'frame' ? requestAnimationFrame(tick) : window.setTimeout(() => tick(performance.now()), 40);
    pending = { driver: next, id };
  }

  function tick(time: number): void {
    pending = null;
    const seconds = clamp((time - (previous ?? time)) / 1000, 0, 0.075);
    previous = time;
    ticking = true;
    try { step(time, seconds); } finally { ticking = false; }
    sync();
  }

  return { sync };
}
