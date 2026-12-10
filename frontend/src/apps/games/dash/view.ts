import { requireElement } from '../../../shared/dom';
import { getLevel } from './levels';
import type { DashRunState, DashSnapshot } from './model';
import type { DashBest } from './preferences';

export function createDashView(body: HTMLElement) {
  body.innerHTML = '<section class="dash-shell" data-state="ready" data-theme="blue" aria-label="Havana Dash">' +
    '<header class="dash-toolbar"><div class="dash-brand"><span class="dash-brand-mark" aria-hidden="true">◇</span><div><strong>HAVANA <b>DASH</b></strong><small>Поймай ритм. Перепрыгни город.</small></div></div>' +
    '<label class="dash-level-label">Трек / уровень<select id="dash-level"><option value="hava">01 · Хава Нагила — легче</option><option value="maoz">02 · Маоз Цур — сложнее</option></select></label></header>' +
    '<div class="dash-settings"><div class="dash-skins" role="group" aria-label="Облик куба"><button type="button" data-dash-skin="star" aria-label="Белый куб со звездой Давида"><canvas width="48" height="48" aria-hidden="true"></canvas><span>Звезда</span></button>' +
    '<button type="button" data-dash-skin="bibi" aria-label="Биби в синей кипе"><canvas width="48" height="48" aria-hidden="true"></canvas><span>Биби</span></button></div>' +
    '<div class="dash-audio"><button id="dash-mute" type="button" aria-label="Выключить звук">Звук</button><input id="dash-volume" type="range" min="0" max="1" step="0.05" aria-label="Громкость музыки"></div>' +
    '<span class="dash-tempo">132 BPM · 64 такта</span></div>' +
    '<div class="dash-status"><span id="dash-progress" role="progressbar" aria-label="Прогресс уровня" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i></i><b>0%</b></span><span id="dash-best">Рекорд 0%</span></div>' +
    '<div class="dash-stage"><canvas id="dash-canvas" width="720" height="400" tabindex="0" aria-label="Havana Dash: пробел, стрелка вверх, W или касание — прыжок. Escape — пауза."></canvas>' +
    '<div id="dash-overlay" role="status" aria-live="polite"><span class="dash-overlay-kicker">ОДНА КНОПКА · ЦЕЛЫЙ РИТМ</span><h2>Havana Dash</h2><p>Куб бежит сам. Перепрыгивай шипы и блоки.</p><small>Нажми «Играть», когда будешь готов.</small></div></div>' +
    '<footer class="dash-footer"><div class="dash-actions"><button id="dash-start" type="button">▶ Играть</button><button id="dash-pause" type="button" disabled>Пауза</button><button id="dash-restart" type="button">↺ Заново</button><button id="dash-jump" type="button" disabled>↑ Прыжок</button></div>' +
    '<div class="dash-footnote"><span>ПРОБЕЛ / ↑ / W / касание</span><span class="dash-audio-state" role="status">Музыка начнётся только по кнопке</span></div></footer></section>';

  const shell = requireElement(body, '.dash-shell');
  const canvas = requireElement<HTMLCanvasElement>(shell, '#dash-canvas');
  const overlay = requireElement(shell, '#dash-overlay');
  const kicker = requireElement(overlay, 'span');
  const heading = requireElement(overlay, 'h2');
  const description = requireElement(overlay, 'p');
  const hint = requireElement(overlay, 'small');
  const startButton = requireElement<HTMLButtonElement>(shell, '#dash-start');
  const pauseButton = requireElement<HTMLButtonElement>(shell, '#dash-pause');
  const restartButton = requireElement<HTMLButtonElement>(shell, '#dash-restart');
  const jumpButton = requireElement<HTMLButtonElement>(shell, '#dash-jump');
  const levelSelect = requireElement<HTMLSelectElement>(shell, '#dash-level');
  const volumeInput = requireElement<HTMLInputElement>(shell, '#dash-volume');
  const muteButton = requireElement<HTMLButtonElement>(shell, '#dash-mute');
  const progressNode = requireElement(shell, '#dash-progress');
  const progressFill = requireElement(progressNode, 'i');
  const progressLabel = requireElement(progressNode, 'b');
  const bestNode = requireElement(shell, '#dash-best');
  const audioLabel = requireElement(shell, '.dash-audio-state');
  const tempo = requireElement(shell, '.dash-tempo');
  const skins = (['star', 'bibi'] as const).map(skin => {
    const button = requireElement<HTMLButtonElement>(shell, `[data-dash-skin="${skin}"]`);
    return { skin, button, canvas: requireElement<HTMLCanvasElement>(button, 'canvas') };
  });
  let lastState: DashRunState = 'ready';

  function reset(level: string): void {
    lastState = 'ready';
    levelSelect.value = level;
    audioLabel.textContent = 'Музыка начнётся только по кнопке';
  }

  function updateVolume(volume: number): void {
    volumeInput.value = String(volume);
    muteButton.textContent = volume ? 'Звук' : 'Тихо';
    muteButton.setAttribute('aria-label', volume ? 'Выключить звук' : 'Включить звук');
    muteButton.setAttribute('aria-pressed', String(volume === 0));
  }

  function update(snapshot: DashSnapshot, starting: boolean, best: DashBest): void {
    const { state, progress } = snapshot;
    const level = getLevel(snapshot.level);
    const percent = Math.floor(progress);
    shell.dataset.state = state;
    shell.dataset.theme = level.theme;
    shell.dataset.starting = String(starting);
    shell.setAttribute('aria-busy', String(starting));
    progressNode.setAttribute('aria-valuenow', String(percent));
    progressFill.style.width = `${progress}%`;
    progressLabel.textContent = `${percent}%`;
    bestNode.textContent = `Рекорд ${Math.floor(Math.max(best[snapshot.level], progress))}%`;
    tempo.textContent = `${level.bpm} BPM · ${level.beats} долей`;
    startButton.disabled = state === 'playing' || starting;
    startButton.textContent = starting ? 'Подождите…' : state === 'paused' ? '▶ Продолжить' :
      state === 'dead' || state === 'won' ? '▶ Ещё раз' : '▶ Играть';
    pauseButton.disabled = state !== 'playing' && !starting;
    jumpButton.disabled = state !== 'playing';
    overlay.hidden = state === 'playing';
    if (lastState !== state || !overlay.dataset.initialized) {
      const content = {
        ready: ['ОДНА КНОПКА · ЦЕЛЫЙ РИТМ', 'Havana Dash', 'Куб бежит сам. Перепрыгивай шипы и блоки.', 'Нажми «Играть», когда будешь готов.'],
        playing: null,
        paused: ['РИТМ НА ПАУЗЕ', 'Не спеши', 'Твой прогресс на месте. Музыка тоже ждёт.', 'Нажми «Продолжить».'],
        dead: ['ПОПЫТКА ЗА ПОПЫТКОЙ', 'Ещё один прыжок!', `${percent}% уровня · присмотрись к следующему препятствию.`, 'Нажми «Ещё раз». Ты уже знаешь дорогу.'],
        won: ['100% · ЧИСТЫЙ РИТМ', 'Отличный пробег!', `${level.title} — уровень пройден.`, snapshot.level === 'hava' ?
          'Попробуй «Маоз Цур»: препятствия плотнее.' : 'Оба ритма тебе по плечу. Повторим?'],
      } as const;
      const copy = content[state];
      if (copy) {
        [kicker.textContent, heading.textContent, description.textContent, hint.textContent] = copy;
      }
      overlay.dataset.initialized = 'true';
    }
    lastState = state;
  }

  return { shell, canvas, startButton, pauseButton, restartButton, jumpButton, levelSelect, volumeInput,
    muteButton, audioLabel, skins, reset, updateVolume, update };
}
