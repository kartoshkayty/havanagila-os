import { requireElement } from '../../../shared/dom';
import type { JumpRunState, JumpSnapshot } from './model';

export function createJumpView(body: HTMLElement, windowElement: HTMLElement) {
  body.innerHTML = `<section class="jump-game" data-state="ready" aria-label="Bibi Jump">
    <header class="jump-hud"><div class="jump-brand"><span class="jump-eyebrow">МИНИ-АРКАДА</span><strong>Bibi Jump<span>↑</span></strong></div>
    <div class="jump-counters"><div><span>ВЫСОТА</span><strong><b id="jump-score">0</b><small> м</small></strong></div><div><span>РЕКОРД</span><strong><b id="jump-best">0</b><small> м</small></strong></div></div>
    <button id="jump-pause" type="button" aria-label="Приостановить игру" title="Пауза · P" disabled>Ⅱ</button></header>
    <div class="jump-stage"><canvas id="jump-canvas" width="840" height="1120" tabindex="0" role="img" aria-label="Биби в синей кипе прыгает по платформам. Управляйте стрелками или кнопками внизу."></canvas>
    <div id="jump-overlay" class="jump-overlay"><div class="jump-card"><span class="jump-card-label">ТОЛЬКО ВВЕРХ!</span><h2 id="jump-message">Ещё на этаж выше?</h2><p id="jump-description">Прыжки — сами. Направление — за вами.<br>Ловите платформы и набирайте высоту.</p>
    <div class="jump-key-guide"><span><kbd>←</kbd> <kbd>→</kbd> или <kbd>A</kbd> <kbd>D</kbd></span><small>За краем экрана — другая сторона</small></div>
    <button id="jump-start" class="jump-primary" type="button">Поехали! <span>↑</span></button><button id="jump-restart" class="jump-primary" type="button" hidden>Ещё попытка <span>↗</span></button><small class="jump-space-hint">Пробел — старт · P — пауза</small></div></div>
    <span class="jump-paper-label" aria-hidden="true">ВЫШЕ ОБЛАКОВ · BIBI JUMP</span></div>
    <footer class="jump-footer"><div class="jump-touch"><button id="jump-left" type="button" aria-label="Двигаться влево">← <span>ВЛЕВО</span></button><span class="jump-bounce-hint">Прыгаем<br>автоматически</span><button id="jump-right" type="button" aria-label="Двигаться вправо"><span>ВПРАВО</span> →</button></div><div class="jump-footer-meta"><p>Держите направление. Не теряйте платформу.</p><button id="jump-new" type="button" title="Начать новый забег">↻ Заново</button></div></footer></section>`;

  const root = requireElement(body, '.jump-game');
  const canvas = requireElement<HTMLCanvasElement>(root, '#jump-canvas');
  const overlay = requireElement(root, '#jump-overlay');
  const startButton = requireElement<HTMLButtonElement>(root, '#jump-start');
  const restartButton = requireElement<HTMLButtonElement>(root, '#jump-restart');
  const newButton = requireElement<HTMLButtonElement>(root, '#jump-new');
  const pauseButton = requireElement<HTMLButtonElement>(root, '#jump-pause');
  const leftButton = requireElement<HTMLButtonElement>(root, '#jump-left');
  const rightButton = requireElement<HTMLButtonElement>(root, '#jump-right');
  const score = requireElement(root, '#jump-score');
  const best = requireElement(root, '#jump-best');
  const message = requireElement(root, '#jump-message');
  const description = requireElement(root, '#jump-description');
  let shownState: JumpRunState | undefined;

  function updateCounters(snapshot: JumpSnapshot): void {
    root.dataset.state = windowElement.dataset.state = snapshot.state;
    score.textContent = String(snapshot.score);
    best.textContent = String(snapshot.best);
  }

  function updateOverlay(snapshot: JumpSnapshot): boolean {
    const { state } = snapshot;
    if (shownState === state) return false;
    shownState = state;
    overlay.hidden = state === 'playing';
    pauseButton.disabled = state !== 'playing' && state !== 'paused';
    pauseButton.textContent = state === 'paused' ? '▶' : 'Ⅱ';
    pauseButton.setAttribute('aria-label', state === 'paused' ? 'Продолжить игру' : 'Приостановить игру');
    pauseButton.title = state === 'paused' ? 'Продолжить · Пробел' : 'Пауза · P';
    startButton.hidden = state === 'gameover';
    restartButton.hidden = state !== 'gameover';
    if (state === 'paused') {
      message.textContent = 'Передышка на высоте';
      description.textContent = 'Всё на месте. Продолжим, когда будете готовы.';
      startButton.innerHTML = 'Продолжить <span>↑</span>';
    } else if (state === 'gameover') {
      message.textContent = 'Хороший полёт!';
      description.textContent = `Высота: ${snapshot.score} м. Рекорд: ${snapshot.best} м. Ещё выше?`;
    }
    return true;
  }

  return { root, canvas, startButton, restartButton, newButton, pauseButton, leftButton, rightButton,
    updateCounters, updateOverlay };
}
