import { createDashSound } from '../../../audio/dash';
import type { DashSound, DashSoundState } from '../../../audio/dash';
import { clamp } from '../../../shared/math';
import { createListeners } from '../listeners';
import { mountedGames } from '../mounted';
import { DASH_PHYSICS as P } from './levels';
import { createDashModel } from './model';
import type { DashSnapshot } from './model';
import { loadDashPreferences, saveDashPreferences } from './preferences';
import type { DashBest, DashSkin } from './preferences';
import { crashParticles, createDashRenderer } from './renderer';
import type { DashParticle } from './renderer';
import { createDashView } from './view';

export interface DashGameOptions {
  windowElement: HTMLElement;
  portraitImage?: HTMLImageElement | null;
  onNotice?: (message: string) => void;
  onBeforePlay?: () => void;
}

export interface DashGameSnapshot extends DashSnapshot {
  skin: DashSkin;
  best: DashBest;
  volume: number;
  silent: boolean;
  starting: boolean;
  audio: DashSoundState | null;
}

export interface DashGame {
  pause(): void;
  destroy(): void;
  getState(): DashGameSnapshot;
}

function audioClockStopped(contextState: DashSoundState['contextState'] | 'unavailable'): boolean {
  return !!contextState && contextState !== 'running' && contextState !== 'unavailable';
}

export function createDashGame(options: DashGameOptions): DashGame {
  if (!options?.windowElement) throw new Error('Havana Dash needs a windowElement');
  const { windowElement, portraitImage, onNotice, onBeforePlay } = options;
  const body = windowElement.querySelector<HTMLElement>('.window-body');
  if (!body) throw new Error('Havana Dash needs its own .window-body');
  mountedGames.get(windowElement)?.destroy();

  const doc = windowElement.ownerDocument;
  const win = doc.defaultView ?? window;
  const { best, level: initialLevel, ...preferences } = loadDashPreferences(win);
  let { skin, volume } = preferences;
  let lastVolume = volume || 0.5;
  const model = createDashModel({ level: initialLevel });
  const view = createDashView(body);
  const renderer = createDashRenderer(view.canvas, portraitImage ?? null);
  const { listen, dispose } = createListeners();
  const held = new Set<string>();
  const motion = win.matchMedia?.('(prefers-reduced-motion: reduce)');
  let reduced = !!motion?.matches;
  let destroyed = false;
  let raf = 0;
  let sound: DashSound | null = null;
  let silent = false;
  let starting = false;
  let generation = 0;
  let silentBase = 0;
  let silentAt = 0;
  let particles: DashParticle[] = [];

  view.levelSelect.value = model.getState().level;
  view.volumeInput.value = String(volume);

  function save(): void {
    saveDashPreferences(win, { best, skin, volume, level: model.getState().level });
  }

  function notice(text: string): void {
    view.audioLabel.textContent = text;
    try { onNotice?.(text); } catch { /* A notice cannot interrupt the game. */ }
  }

  function visible(): boolean {
    return !destroyed && windowElement.isConnected && !windowElement.hidden && !doc.hidden &&
      win.getComputedStyle(windowElement).display !== 'none' && win.getComputedStyle(windowElement).visibility !== 'hidden';
  }

  function active(): boolean {
    return visible() && windowElement.classList.contains('focused') && (!doc.hasFocus || doc.hasFocus());
  }

  function stopFrame(): void {
    if (raf) win.cancelAnimationFrame(raf);
    raf = 0;
  }

  function soundtrackStop(reset: boolean): void {
    if (!sound) return;
    try {
      if (reset) sound.stop();
      else sound.pause();
    } catch { /* The game can continue independently of audio. */ }
  }

  function remember(s: DashSnapshot): void {
    if (s.progress > best[s.level]) {
      best[s.level] = s.progress;
      save();
    }
  }

  function wallPosition(): number {
    return silentBase + (win.performance.now() - silentAt) / 1000;
  }

  function pausedTimeline(): void {
    const s = model.getState();
    if (s.state !== 'playing') return;
    const target = silent ? wallPosition() : sound ? sound.getPosition() : s.elapsed;
    if (Number.isFinite(target) && target >= s.elapsed && target - s.elapsed <= P.maxFrame) model.advanceTo(target);
  }

  function draw(s: DashSnapshot): void {
    renderer.draw(s, { skin, reduced, particles });
  }

  function update(s: DashSnapshot): void {
    view.update(s, starting, best);
  }

  function previews(): void {
    for (const preview of view.skins) {
      preview.button.setAttribute('aria-pressed', String(preview.skin === skin));
      renderer.preview(preview.canvas, preview.skin);
    }
    draw(model.getState());
  }

  function pause(): void {
    if (destroyed) return;
    ++generation;
    held.clear();
    // Freeze the audio clock first, then advance to that exact frozen sample.
    soundtrackStop(false);
    try { pausedTimeline(); } catch { /* Keep the current sample if the clock is unavailable. */ }
    starting = false;
    model.pause();
    stopFrame();
    const s = model.getState();
    if (s.state === 'dead' || s.state === 'won') finish(s);
    remember(s);
    update(s);
    draw(s);
  }

  async function play(): Promise<void> {
    if (destroyed || starting || !active()) return;
    let s = model.getState();
    if (s.state === 'playing') return;
    if (s.state === 'dead' || s.state === 'won') {
      s = model.reset(s.level);
      particles = [];
    }
    const token = ++generation;
    starting = true;
    update(s);
    view.audioLabel.textContent = 'Подключаем ритм…';
    let played = false;
    try {
      sound ??= createDashSound();
      sound.setVolume(volume);
      // The parent can stop calculator music at the exact explicit-play boundary.
      onBeforePlay?.();
      played = await sound.play(s.level, s.elapsed);
    } catch { played = false; }
    if (destroyed || token !== generation || !active()) {
      if (token === generation) pause();
      else if (!starting && model.getState().state !== 'playing') soundtrackStop(false);
      return;
    }
    starting = false;
    silent = !played;
    if (silent) {
      soundtrackStop(true);
      notice('Без звука: музыка недоступна. Ритм и игра работают.');
    } else view.audioLabel.textContent = 'Музыка синхронизирована с уровнем';
    silentBase = s.elapsed;
    silentAt = win.performance.now();
    if (s.state === 'paused') model.resume();
    else model.start();
    held.clear();
    view.canvas.focus({ preventScroll: true });
    update(model.getState());
    stopFrame();
    raf = win.requestAnimationFrame(frame);
  }

  function reset(level: string = model.getState().level): void {
    ++generation;
    starting = false;
    soundtrackStop(true);
    stopFrame();
    held.clear();
    remember(model.getState());
    const s = model.reset(level);
    particles = [];
    view.reset(level);
    save();
    update(s);
    draw(s);
  }

  function finish(s: DashSnapshot): void {
    ++generation;
    starting = false;
    soundtrackStop(true);
    held.clear();
    remember(s);
    if (s.state === 'dead') particles = crashParticles(s, reduced);
    view.audioLabel.textContent = s.state === 'won' ? 'Финиш! Музыка остановлена.' : 'Ещё попытка? Музыка остановлена.';
  }

  function frame(): void {
    raf = 0;
    if (!active()) { pause(); return; }
    let s = model.getState();
    if (s.state !== 'playing') return;
    let position: number;
    try {
      if (silent) position = wallPosition();
      else {
        if (!sound) throw new Error('Audio clock is not initialized');
        if (audioClockStopped(sound.getState().contextState)) {
          pause();
          notice('Звук приостановлен. Нажми «Продолжить».');
          return;
        }
        position = sound.getPosition();
      }
    } catch {
      pause();
      notice('Потерян аудиоритм. Нажми «Продолжить».');
      return;
    }
    const delta = position - s.elapsed;
    if (!Number.isFinite(position) || delta > P.maxFrame + 0.001 || delta < -0.05) {
      pause();
      notice('Пауза: окно потеряло ритм. Продолжи с того же места.');
      return;
    }
    s = model.advanceTo(position);
    if (s.state === 'dead' || s.state === 'won') finish(s);
    update(s);
    draw(s);
    if (s.state === 'playing') raf = win.requestAnimationFrame(frame);
  }

  function syncJump(): void {
    if (!active() || model.getState().state !== 'playing') return;
    try { pausedTimeline(); } catch { /* Jump from the current sample if the clock is unavailable. */ }
    const s = model.getState();
    if (s.state === 'dead' || s.state === 'won') {
      finish(s);
      stopFrame();
      update(s);
      draw(s);
      return;
    }
    model.jump();
    draw(model.getState());
  }

  function volumeChanged(value: number | string): void {
    volume = clamp(Number(value) || 0, 0, 1);
    if (volume) lastVolume = volume;
    sound?.setVolume(volume);
    view.updateVolume(volume);
    save();
  }

  listen(view.startButton, 'click', play);
  listen(view.pauseButton, 'click', pause);
  listen(view.restartButton, 'click', () => reset());
  listen(view.levelSelect, 'change', () => reset(view.levelSelect.value));
  listen(view.volumeInput, 'input', () => volumeChanged(view.volumeInput.value));
  listen(view.muteButton, 'click', () => volumeChanged(volume ? 0 : lastVolume));
  for (const choice of view.skins) {
    listen(choice.button, 'click', () => { skin = choice.skin; save(); previews(); });
  }

  function pointerJump(event: PointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    view.canvas.focus({ preventScroll: true });
    syncJump();
  }

  listen(view.canvas, 'pointerdown', pointerJump);
  listen(view.jumpButton, 'pointerdown', pointerJump);
  // Keyboard-activated native jump button retains native semantics, without a double pointer jump.
  listen(view.jumpButton, 'click', event => { if (event.detail === 0) syncJump(); });
  listen(doc, 'keydown', event => {
    if (!active() || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.target instanceof win.Element &&
        event.target.closest('input,textarea,select,button,a,[contenteditable]:not([contenteditable="false"]),[role="textbox"]')) return;
    if (event.code === 'Escape') { event.preventDefault(); pause(); return; }
    if (event.code === 'KeyP') {
      event.preventDefault();
      if (!event.repeat) {
        if (model.getState().state === 'paused') void play();
        else pause();
      }
      return;
    }
    if (event.code !== 'Space' && event.code !== 'ArrowUp' && event.code !== 'KeyW') return;
    if (model.getState().state !== 'playing') return;
    event.preventDefault();
    if (event.repeat || held.has(event.code)) return;
    held.add(event.code);
    syncJump();
  });
  listen(doc, 'keyup', event => { held.delete(event.code); });
  listen(win, 'blur', pause);
  listen(doc, 'visibilitychange', () => { if (doc.hidden) pause(); });
  function pauseOutside(event: Event): void {
    if (!(event.target instanceof win.Node) || !windowElement.contains(event.target)) pause();
  }
  listen(doc, 'pointerdown', pauseOutside, true);
  listen(doc, 'focusin', pauseOutside);
  listen(windowElement, 'focusout', () => {
    Promise.resolve().then(() => { if (!destroyed && !windowElement.contains(doc.activeElement)) pause(); });
  });
  const observer = new win.MutationObserver(() => { if (!active()) pause(); });
  observer.observe(windowElement, { attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
  // A removed desktop window must also stop its audio and animation.
  const removalObserver = new win.MutationObserver(() => { if (!windowElement.isConnected) pause(); });
  removalObserver.observe(doc.documentElement, { childList: true, subtree: true });
  if (portraitImage) listen(portraitImage, 'load', () => { renderer.portraitLoaded(); previews(); });
  if (motion && typeof motion.addEventListener === 'function') {
    listen(motion, 'change', event => { reduced = event.matches; draw(model.getState()); });
  }

  volumeChanged(volume);
  previews();
  update(model.getState());

  const controller: DashGame = Object.freeze({
    pause,
    getState(): DashGameSnapshot {
      let audio: DashSoundState | null = null;
      try { if (sound) audio = { ...sound.getState() }; } catch { /* The audio snapshot is optional. */ }
      return { ...model.getState(), skin, best: { ...best }, volume, silent, starting, audio };
    },
    destroy(): void {
      if (destroyed) return;
      pause();
      destroyed = true;
      ++generation;
      stopFrame();
      observer.disconnect();
      removalObserver.disconnect();
      dispose();
      try { sound?.destroy(); } catch { /* Always release the view, even if audio teardown fails. */ }
      if (mountedGames.get(windowElement) === controller) mountedGames.delete(windowElement);
      view.shell.remove();
    },
  });
  mountedGames.set(windowElement, controller);
  return controller;
}
