import { readStorage, writeStorage } from '../../../shared/storage';
import { createListeners } from '../listeners';
import { mountedGames } from '../mounted';
import { createJumpModel } from './model';
import type { JumpSnapshot } from './model';
import { createJumpRenderer } from './renderer';
import { createJumpView } from './view';

export const BEST_KEY = 'havanagila.bibi-jump.best.v1';

export interface JumpGameOptions {
  windowElement: HTMLElement;
  portraitImage?: HTMLImageElement | null;
  onNotice?: (message: string) => void;
}

export interface JumpGame {
  pause(): void;
  destroy(): void;
  getState(): JumpSnapshot;
}

type DirectionKey = 'ArrowLeft' | 'ArrowRight' | 'KeyA' | 'KeyD';
const jumpGames = new WeakMap<HTMLElement, JumpGame>();

function isDirectionKey(code: string): code is DirectionKey {
  return code === 'ArrowLeft' || code === 'ArrowRight' || code === 'KeyA' || code === 'KeyD';
}

export function createJumpGame(options: JumpGameOptions): JumpGame {
  if (!options?.windowElement) throw new TypeError('Bibi Jump requires windowElement');
  const { windowElement, portraitImage, onNotice } = options;
  const existing = jumpGames.get(windowElement);
  if (existing) return existing;
  const body = windowElement.querySelector<HTMLElement>('.window-body');
  if (!body) throw new TypeError('Bibi Jump requires .window-body');
  mountedGames.get(windowElement)?.destroy();

  const doc = windowElement.ownerDocument;
  const win = doc.defaultView ?? window;
  const storedBest = Number(readStorage(BEST_KEY)) || 0;
  const model = createJumpModel({ best: Number.isFinite(storedBest) ? storedBest : 0 });
  const view = createJumpView(body, windowElement);
  const portrait = portraitImage || doc.querySelector<HTMLImageElement>('.dancer-head img, img.dancer-head');
  const draw = createJumpRenderer(view.canvas, portrait);
  const { listen, dispose } = createListeners();
  const keys = new Set<string>();
  const pointers = new Map<number, -1 | 1>();
  let raf = 0;
  let lastTime = 0;
  let destroyed = false;
  let savedBest = storedBest;

  function active(): boolean {
    return !destroyed && windowElement.isConnected && !doc.hidden &&
      windowElement.classList.contains('focused') && !windowElement.closest('[hidden], .hidden') &&
      win.getComputedStyle(windowElement).display !== 'none' &&
      win.getComputedStyle(windowElement).visibility !== 'hidden';
  }

  function clearKeys(): void {
    keys.clear();
    pointers.clear();
    view.leftButton.classList.remove('is-held');
    view.rightButton.classList.remove('is-held');
  }

  function axis(): number {
    const values = Array.from(pointers.values());
    return Number(keys.has('ArrowRight') || keys.has('KeyD') || values.includes(1)) -
      Number(keys.has('ArrowLeft') || keys.has('KeyA') || values.includes(-1));
  }

  function saveBest(best: number): void {
    if (best <= savedBest) return;
    savedBest = best;
    writeStorage(BEST_KEY, String(best));
  }

  function sync(): JumpSnapshot {
    const snapshot = model.getState();
    view.updateCounters(snapshot);
    saveBest(snapshot.best);
    draw(snapshot);
    if (view.updateOverlay(snapshot) && snapshot.state === 'gameover') {
      clearKeys();
      try { onNotice?.(`Bibi Jump · ${snapshot.score} м`); } catch { /* A notice cannot interrupt the game. */ }
    }
    return snapshot;
  }

  function stopLoop(): void {
    if (raf) win.cancelAnimationFrame(raf);
    raf = 0;
    lastTime = 0;
  }

  function pause(): void {
    clearKeys();
    stopLoop();
    model.pause();
    if (!destroyed) sync();
  }

  function frame(time: number): void {
    raf = 0;
    if (!active()) { pause(); return; }
    const dt = lastTime ? (time - lastTime) / 1000 : 0;
    lastTime = time;
    // A throttled tab is a pause, never a several-second fall.
    if (dt > 1) { pause(); return; }
    model.step(dt, axis());
    if (sync().state === 'playing') raf = win.requestAnimationFrame(frame);
    else stopLoop();
  }

  function play(): void {
    if (!active()) return;
    const { state } = model.getState();
    if (state === 'playing') return;
    clearKeys();
    if (state === 'paused') model.resume();
    else model.start();
    sync();
    view.canvas.focus({ preventScroll: true });
    stopLoop();
    raf = win.requestAnimationFrame(frame);
  }

  listen(view.startButton, 'click', play);
  listen(view.restartButton, 'click', play);
  listen(view.newButton, 'click', () => {
    if (!active()) return;
    clearKeys();
    stopLoop();
    model.start();
    sync();
    view.canvas.focus({ preventScroll: true });
    raf = win.requestAnimationFrame(frame);
  });
  listen(view.pauseButton, 'click', () => model.getState().state === 'playing' ? pause() : play());
  listen(win, 'keydown', event => {
    if (!active() || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.target instanceof win.Element &&
        event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    const { code } = event;
    if (code !== 'Space' && code !== 'KeyP' && !isDirectionKey(code)) return;
    const { state } = model.getState();
    if (code === 'Space' || code === 'KeyP') {
      event.preventDefault();
      if (event.repeat) return;
      if (code === 'KeyP') {
        if (state === 'playing') pause();
        else if (state === 'paused') play();
      } else if (state !== 'playing') play();
    } else if (state === 'playing') {
      event.preventDefault();
      keys.add(code);
    }
  });
  listen(win, 'keyup', event => { keys.delete(event.code); });

  for (const [direction, button] of [[-1, view.leftButton], [1, view.rightButton]] as const) {
    listen(button, 'pointerdown', event => {
      if (!active() || model.getState().state !== 'playing') return;
      event.preventDefault();
      pointers.set(event.pointerId, direction);
      button.classList.add('is-held');
      try { button.setPointerCapture(event.pointerId); } catch { /* Capture is optional. */ }
    });
    function release(event: PointerEvent): void {
      pointers.delete(event.pointerId);
      button.classList.remove('is-held');
    }
    listen(button, 'pointerup', release);
    listen(button, 'pointercancel', release);
    listen(button, 'lostpointercapture', release);
    listen(button, 'contextmenu', event => event.preventDefault());
  }

  listen(win, 'blur', pause);
  listen(doc, 'visibilitychange', () => { if (doc.hidden) pause(); });
  const observer = new win.MutationObserver(() => { if (!active()) pause(); });
  observer.observe(windowElement, { attributes: true, attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'] });
  if (portrait) listen(portrait, 'load', () => { if (!destroyed) draw(model.getState()); });

  function destroy(): void {
    if (destroyed) return;
    pause();
    destroyed = true;
    observer.disconnect();
    dispose();
    if (jumpGames.get(windowElement) === controller) jumpGames.delete(windowElement);
    if (mountedGames.get(windowElement) === controller) mountedGames.delete(windowElement);
    view.root.remove();
  }

  const controller: JumpGame = Object.freeze({ pause, destroy, getState: model.getState });
  jumpGames.set(windowElement, controller);
  mountedGames.set(windowElement, controller);
  sync();
  return controller;
}
