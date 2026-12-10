import { requireElement } from '../../shared/dom';
import { CANVAS_HEIGHT, CANVAS_WIDTH } from './drawing';
import { tools } from './tools';

export const START_COLOR = '#214fde';
export const START_SIZE = 5;
export const START_STAR_SIZE = 48;

const palette = [
  [START_COLOR, 'Синий'], ['#153262', 'Тёмно-синий'], ['#111827', 'Чёрный'], ['#ffffff', 'Белый'],
  ['#718096', 'Серый'], ['#e44857', 'Красный'], ['#f28c38', 'Оранжевый'], ['#f6c945', 'Жёлтый'],
  ['#37a879', 'Зелёный'], ['#35a8c9', 'Голубой'], ['#9256c8', 'Фиолетовый'], ['#ed85b3', 'Розовый'],
] as const;

const icons = {
  undo: '<path d="m8 4-5 5 5 5M3 9h11a6 6 0 0 1 0 12"/>',
  redo: '<path d="m16 4 5 5-5 5m5-5H10a6 6 0 0 0 0 12"/>',
  clear: '<path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
  save: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v6h16v-6"/>',
};

function svg(paths: string): string {
  return `<svg class="paint-icon" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
}

function actionRibbon(): string {
  return [
    '<div class="paint-ribbon">',
    '<div class="paint-heading"><span class="paint-eyebrow">МАСТЕРСКАЯ</span><strong>Чистый лист. Ваша идея.</strong></div>',
    '<div class="paint-actions" role="group" aria-label="Действия с рисунком">',
    `<button type="button" id="paint-undo" title="Отменить (Ctrl+Z)" aria-label="Отменить (Ctrl+Z)">${svg(icons.undo)}</button>`,
    `<button type="button" id="paint-redo" title="Повторить (Ctrl+Y / Ctrl+Shift+Z)" aria-label="Повторить (Ctrl+Y / Ctrl+Shift+Z)">${svg(icons.redo)}</button>`,
    `<button type="button" id="paint-clear" title="Очистить холст">${svg(icons.clear)}<span>Очистить</span></button>`,
    `<button type="button" id="paint-save" class="paint-save" title="Скачать рисунок в PNG">${svg(icons.save)}<span>Скачать PNG</span></button>`,
    '</div></div>',
  ].join('');
}

function settings(): string {
  const swatches = palette.map(([color, label]) => (
    `<button type="button" class="paint-swatch" data-paint-color="${color}" style="--paint-swatch:${color}" `
    + `title="${label}" aria-label="${label}" aria-pressed="false"></button>`
  )).join('');
  return [
    '<div class="paint-settings">',
    '<div class="paint-color-group"><span class="paint-label">Цвет</span><div class="paint-palette" role="group" aria-label="Палитра">',
    swatches,
    `</div><label class="paint-custom" title="Выбрать свой цвет"><input id="paint-color" type="color" value="${START_COLOR}" aria-label="Свой цвет"><span>Свой</span></label></div>`,
    `<label class="paint-setting" for="paint-size"><span>Толщина <output id="paint-size-value" for="paint-size">${START_SIZE} px</output></span>`
      + `<input id="paint-size" type="range" min="1" max="48" value="${START_SIZE}" title="Толщина линии в пикселях"></label>`,
    `<label class="paint-setting" for="paint-star-size"><span>Радиус звезды <output id="paint-star-value" for="paint-star-size">${START_STAR_SIZE} px</output></span>`
      + `<input id="paint-star-size" type="range" min="12" max="160" value="${START_STAR_SIZE}" title="Радиус звезды при одиночном нажатии"></label>`,
    '<label class="paint-fill"><input id="paint-fill" type="checkbox">Заливка фигур</label></div>',
  ].join('');
}

function workspace(): string {
  const toolButtons = tools.map(({ id, label, shortcut, paths }) => {
    const description = `${label} (${shortcut})`;
    return `<button type="button" class="paint-tool" data-paint-tool="${id}" title="${description}" aria-label="${description}" aria-pressed="false">`
      + `${svg(paths)}<span>${label}</span><kbd>${shortcut}</kbd></button>`;
  }).join('');
  return [
    '<div class="paint-workspace"><div class="paint-tools" role="group" aria-label="Инструменты рисования">',
    toolButtons,
    '</div><div class="paint-paper-area"><div class="paint-paper">',
    `<canvas id="paint-canvas" width="${CANVAS_WIDTH}" height="${CANVAS_HEIGHT}" tabindex="0" role="img" `
      + `aria-label="Холст для рисования, ${CANVAS_WIDTH} на ${CANVAS_HEIGHT} пикселей. Выберите инструмент и рисуйте мышью, пером или пальцем." `
      + 'aria-describedby="paint-hint">Для рисования необходим браузер с поддержкой Canvas.</canvas>',
    `</div><div class="paint-paper-caption"><span>${CANVAS_WIDTH} × ${CANVAS_HEIGHT} px</span><span>Белый холст · PNG</span></div></div></div>`,
  ].join('');
}

export function createPaintView(body: Element) {
  const root = document.createElement('div');
  root.className = 'paint-app';
  root.innerHTML = actionRibbon() + settings() + workspace()
    + '<div class="paint-status"><span class="paint-status-dot" aria-hidden="true"></span><span id="paint-hint" role="status" aria-live="polite"></span>'
    + '<span class="paint-session" title="Рисунок остаётся при закрытии окна, но не при перезагрузке страницы">В этой сессии</span></div>';
  body.append(root);
  return {
    root,
    canvas: requireElement<HTMLCanvasElement>(root, '#paint-canvas'),
    hint: requireElement(root, '#paint-hint'),
    swatches: root.querySelectorAll<HTMLButtonElement>('[data-paint-color]'),
    toolButtons: root.querySelectorAll<HTMLButtonElement>('[data-paint-tool]'),
    colorInput: requireElement<HTMLInputElement>(root, '#paint-color'),
    sizeInput: requireElement<HTMLInputElement>(root, '#paint-size'),
    sizeOutput: requireElement<HTMLOutputElement>(root, '#paint-size-value'),
    starInput: requireElement<HTMLInputElement>(root, '#paint-star-size'),
    starOutput: requireElement<HTMLOutputElement>(root, '#paint-star-value'),
    fillInput: requireElement<HTMLInputElement>(root, '#paint-fill'),
    undo: requireElement<HTMLButtonElement>(root, '#paint-undo'),
    redo: requireElement<HTMLButtonElement>(root, '#paint-redo'),
    clear: requireElement<HTMLButtonElement>(root, '#paint-clear'),
    save: requireElement<HTMLButtonElement>(root, '#paint-save'),
  };
}
