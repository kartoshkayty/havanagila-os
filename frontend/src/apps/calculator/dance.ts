import type { HavaPlayerState } from '../../audio/hava';
import { requireElement } from '../../shared/dom';
import { readStorage, writeStorage } from '../../shared/storage';

const danceKey = 'havanagila-dance';
const beatKey = 'havanagila-system-beat';

// Use the same AudioContext clock as the tune, not an independent CSS timer.
export function mountDance(windowElement: HTMLElement) {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const dancer = requireElement(windowElement, '#dancer');
  const head = requireElement<HTMLImageElement>(windowElement, '#dancer-head');
  const stage = requireElement(windowElement, '#dance-stage');
  const bars = windowElement.querySelectorAll<HTMLElement>('.equalizer i');
  const miniBars = document.querySelectorAll<HTMLElement>('.mini-equalizer i');
  const floatingNotes = windowElement.querySelectorAll<HTMLElement>('.floating-note');
  const danceSetting = requireElement<HTMLInputElement>(document, '#dance-setting');
  const danceToggle = requireElement<HTMLButtonElement>(windowElement, '#dance-toggle');
  const beatSetting = requireElement<HTMLInputElement>(document, '#beat-setting');
  const beatHint = requireElement(document, '#beat-setting-hint');
  let danceEnabled = (readStorage(danceKey) ?? String(!reducedMotion.matches)) === 'true';
  let beatEnabled = (readStorage(beatKey) ?? 'true') === 'true';

  function clearSystemBeat(): void {
    document.body.classList.remove('beat-active');
    document.documentElement.style.setProperty('--system-beat', '0');
  }

  function clearDancer(): void {
    dancer.style.transform = '';
    head.style.transform = '';
    stage.style.setProperty('--pulse', '0');
  }

  function clearEqualizers(): void {
    bars.forEach(bar => { bar.style.height = '3px'; });
    miniBars.forEach(bar => { bar.style.transform = ''; });
    floatingNotes.forEach(note => { note.style.translate = ''; });
  }

  function updateBeatSetting(): void {
    beatSetting.checked = beatEnabled && !reducedMotion.matches;
    beatSetting.disabled = reducedMotion.matches;
    beatHint.textContent = reducedMotion.matches
      ? 'Отключено: в системе включено уменьшение движения'
      : 'Мягкое свечение обоев, окон и иконок';
    if (!beatEnabled || reducedMotion.matches) clearSystemBeat();
  }

  function updateDanceSetting(): void {
    danceSetting.checked = danceEnabled;
    danceToggle.textContent = `Танец: ${danceEnabled ? 'вкл.' : 'выкл.'}`;
    danceToggle.setAttribute('aria-pressed', String(danceEnabled));
    document.body.classList.toggle('music-disabled', !danceEnabled);
    if (!danceEnabled) {
      clearDancer();
      clearSystemBeat();
    }
  }

  function setDance(enabled: boolean): void {
    danceEnabled = enabled;
    writeStorage(danceKey, String(enabled));
    updateDanceSetting();
  }
  danceToggle.addEventListener('click', () => setDance(!danceEnabled));
  danceSetting.addEventListener('change', () => setDance(danceSetting.checked));
  beatSetting.addEventListener('change', () => {
    beatEnabled = beatSetting.checked;
    writeStorage(beatKey, String(beatEnabled));
    updateBeatSetting();
  });
  reducedMotion.addEventListener('change', () => {
    updateBeatSetting();
    if (reducedMotion.matches) clearEqualizers();
  });
  updateDanceSetting();
  updateBeatSetting();

  function draw(position: number, state: HavaPlayerState): void {
    const glowActive = beatEnabled && danceEnabled && !reducedMotion.matches && state.volume > 0 && state.contextState === 'running';
    document.body.classList.toggle('beat-active', glowActive);
    // Smooth envelope with one gentle crest per quarter-note beat.
    const glow = glowActive ? Math.pow((1 + Math.cos(position * 2 * Math.PI)) / 2, 2) : 0;
    document.documentElement.style.setProperty('--system-beat', glow.toFixed(4));

    const swing = Math.sin(position * Math.PI);
    const bounce = Math.abs(swing);
    const pulse = Math.pow(1 - (position % 1), 3);
    if (danceEnabled) {
      dancer.style.transform = `translate(${(swing * 7).toFixed(2)}px,${(-bounce * 8).toFixed(2)}px) rotate(${(swing * 6).toFixed(2)}deg)`;
      head.style.transform = `rotate(${(-swing * 7).toFixed(2)}deg) translateY(${(-pulse * 2).toFixed(2)}px)`;
      stage.style.setProperty('--pulse', pulse.toFixed(3));
    } else clearDancer();
    if (!reducedMotion.matches) {
      bars.forEach((bar, index) => { bar.style.height = `${(3 + 9 * Math.abs(Math.sin(position * Math.PI + index * 0.62))).toFixed(1)}px`; });
      miniBars.forEach((bar, index) => { bar.style.transform = `scaleY(${(0.5 + Math.abs(Math.sin(position * Math.PI + index))).toFixed(2)})`; });
      floatingNotes.forEach((note, index) => { note.style.translate = `0 ${(-bounce * (index ? 4 : 8)).toFixed(2)}px`; });
    }
  }

  function reset(): void {
    clearSystemBeat();
    clearDancer();
    clearEqualizers();
  }

  return { draw, reset, clearSystemBeat };
}
