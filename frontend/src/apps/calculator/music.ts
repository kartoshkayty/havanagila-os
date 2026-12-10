import { createHavaPlayer, type HavaPlayerState } from '../../audio/hava';
import { requireElement } from '../../shared/dom';
import { clamp } from '../../shared/math';
import { readStorage, writeStorage } from '../../shared/storage';
import { mountDance } from './dance';

interface CalculatorMusicOptions {
  windowElement: HTMLElement;
  openCalculator: () => void;
  onBeforePlay: () => void;
  onNotice: (message: string) => void;
}

const volumeKey = 'havanagila-volume';

export function mountCalculatorMusic({ windowElement, openCalculator, onBeforePlay, onNotice }: CalculatorMusicOptions) {
  const dance = mountDance(windowElement);
  const stage = requireElement(windowElement, '#dance-stage');
  const toggle = requireElement<HTMLButtonElement>(windowElement, '#music-toggle');
  const icon = requireElement<SVGUseElement>(toggle, 'use');
  const musicStatus = requireElement(windowElement, '#music-status');
  const stageStatus = requireElement(windowElement, '#stage-status');
  const taskbarMusic = requireElement<HTMLButtonElement>(document, '#taskbar-music');
  const taskbarTrack = requireElement(taskbarMusic, '#taskbar-track');
  const taskbarPlay = requireElement(taskbarMusic, '#taskbar-play');
  const bpmLabel = requireElement(windowElement, '#bpm-label');
  const volumeInput = requireElement<HTMLInputElement>(windowElement, '#volume');
  const settingsVolume = requireElement<HTMLInputElement>(document, '#settings-volume');
  const volumeLabel = requireElement(document, '#volume-label');
  let frame = 0;

  const player = createHavaPlayer({ onState: sync, onBeat: beat => { stage.dataset.beat = String(beat.beat); } });

  function resetAnimation(): void {
    cancelAnimationFrame(frame);
    frame = 0;
    dance.reset();
  }

  function animate(): void {
    const state = player.getState();
    if (!state.playing || windowElement.hidden) {
      resetAnimation();
      return;
    }
    dance.draw(player.getBeatPosition() ?? 0, state);
    frame = requestAnimationFrame(animate);
  }

  function sync(state: HavaPlayerState): void {
    const { playing } = state;
    stage.classList.toggle('playing', playing);
    stage.dataset.playing = String(playing);
    taskbarMusic.classList.toggle('playing', playing);
    toggle.setAttribute('aria-pressed', String(playing));
    toggle.setAttribute('aria-label', playing ? 'Приостановить музыку' : 'Включить Хава Нагила');
    icon.setAttribute('href', playing ? '#pause-icon' : '#play-icon');
    musicStatus.textContent = playing ? 'Синтез-версия · сейчас играет'
      : state.error ? 'Нажмите ▶ для запуска' : 'Синтез-версия · на паузе';
    stageStatus.textContent = playing ? 'LIVE · HAVA NAGILA' : 'BIBI DANCE CLUB';
    taskbarTrack.textContent = playing ? 'Hava Nagila' : 'Время для музыки';
    taskbarPlay.textContent = playing ? 'Ⅱ' : '▶';
    taskbarMusic.setAttribute('aria-label', playing ? 'Приостановить Хава Нагила' : 'Включить Хава Нагила в калькуляторе');
    bpmLabel.textContent = `${state.bpm} BPM`;
    if (playing && !frame) frame = requestAnimationFrame(animate);
    if (!playing) resetAnimation();
    if (!state.volume || state.contextState !== 'running') dance.clearSystemBeat();
  }

  async function start(): Promise<void> {
    onBeforePlay();
    const started = await player.start();
    if (!started && !windowElement.hidden) {
      onNotice('Звук пока недоступен. Нажмите ▶ в калькуляторе или разрешите звук в браузере.');
    }
  }

  function toggleMusic(): void {
    if (player.getState().playing) player.stop();
    else void start();
  }

  function setVolume(value: string): void {
    const volume = clamp(Number(value) || 0, 0, 100);
    volumeInput.value = String(volume);
    settingsVolume.value = String(volume);
    volumeLabel.textContent = `${volume}%`;
    player.setVolume(volume / 100);
    writeStorage(volumeKey, String(volume));
  }

  toggle.addEventListener('click', toggleMusic);
  taskbarMusic.addEventListener('click', () => {
    if (windowElement.hidden) openCalculator();
    else toggleMusic();
  });
  setVolume(readStorage(volumeKey) ?? '35');
  for (const input of [volumeInput, settingsVolume]) input.addEventListener('input', () => setVolume(input.value));
  document.addEventListener('visibilitychange', () => { if (document.hidden) player.stop(); });
  window.addEventListener('pagehide', player.stop);

  return { start, stop: player.stop };
}
