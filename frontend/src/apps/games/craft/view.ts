import crowbarIcon from '../../../assets/images/craft-crowbar.svg';
import { requireElement } from '../../../shared/dom';
import { BLOCK_PALETTE } from './blocks';
import { chatMarkup, createCraftChat } from './chat';
import type { ControlMode } from './controls';
import type { CraftMouseProfile } from './mouse-input';
import { DEFAULT_FOV, MAX_FOV, MIN_FOV, nicknamePattern } from './preferences';
import { PANORAMA_THRESHOLD } from './render/view';
import { createCraftRoster } from './roster';
import { CROWBAR_SLOT, HOTBAR_SLOTS, MAX_HP, type Survival } from './survival';

const markup = `
  <div class="craft-shell craft-stage" data-mode="menu" data-connection="idle">
      <canvas id="craft-canvas" tabindex="-1" aria-label="Трёхмерный блочный мир Havana Craft" aria-describedby="craft-control-help"></canvas>
      <div class="craft-crosshair" aria-hidden="true"></div>
      <div class="craft-inventory" hidden>
        <div class="craft-health">
          <span aria-hidden="true">♥</span><meter aria-label="Здоровье" min="0" max="${MAX_HP}" value="${MAX_HP}"></meter><span class="craft-hp" aria-hidden="true"></span>
        </div>
        <div class="craft-hotbar-row">
          <div class="craft-hotbar" role="group" aria-label="Хотбар блоков"></div>
          <button class="craft-tool-slot" type="button" data-slot="${CROWBAR_SLOT + 1}" aria-label="Монтировка, клавиша ${CROWBAR_SLOT + 1}" title="${CROWBAR_SLOT + 1}: Монтировка · добыча вдвое быстрее">
            <img src="${crowbarIcon}" alt="" draggable="false">
            <span class="craft-slot-number" aria-hidden="true">${CROWBAR_SLOT + 1}</span>
          </button>
        </div>
      </div>
      <div class="craft-touch" hidden>
        <div class="craft-dpad" aria-label="Движение" role="group">
          <button type="button" data-craft-move="KeyW" aria-label="Вперёд">▲</button>
          <button type="button" data-craft-move="KeyA" aria-label="Влево">◀</button>
          <button type="button" data-craft-move="KeyS" aria-label="Назад">▼</button>
          <button type="button" data-craft-move="KeyD" aria-label="Вправо">▶</button>
        </div>
        <div class="craft-touch-actions" aria-label="Действия" role="group">
          <button type="button" class="craft-roster-toggle" aria-controls="craft-roster" aria-expanded="false" hidden>Онлайн</button>
          <button type="button" class="craft-chat-touch" aria-controls="craft-chat" hidden>Чат</button>
          <button type="button" data-craft-touch="break" title="Удерживайте для добычи">Добыть</button>
          <button type="button" data-craft-touch="place">Ставить</button>
          <button type="button" data-craft-touch="jump" title="Удерживайте для серии прыжков">Прыжок</button>
        </div>
      </div>
      <button type="button" class="craft-pause" aria-label="Пауза" hidden>Ⅱ</button>
      <section id="craft-roster" class="craft-roster" aria-labelledby="craft-roster-title" hidden>
        <header><strong id="craft-roster-title">Игроки онлайн</strong><span class="craft-roster-count">0</span></header>
        <ul class="craft-roster-list"></ul>
      </section>
      ${chatMarkup}
      <section class="craft-menu" aria-labelledby="craft-menu-title">
        <div class="craft-card craft-pause-card">
          <div class="craft-overline">ОБЩИЙ МИР · ВЫЖИВАНИЕ</div>
          <h2 id="craft-menu-title">Havana Craft</h2>
          <p class="craft-message" role="status">Введите никнейм, чтобы войти в общий мир.</p>
          <p class="craft-notice" role="status" hidden></p>
          <form id="craft-join" class="craft-join">
            <label for="craft-nickname">Никнейм</label>
            <input id="craft-nickname" name="nickname" placeholder="Например, Builder_01" required minlength="3" maxlength="16" pattern="${nicknamePattern}" title="3–16 латинских букв, цифр или знаков подчёркивания" autocapitalize="off" spellcheck="false" autocomplete="username">
            <button type="submit" class="craft-play">Подключиться</button>
          </form>
          <div class="craft-menu-actions" hidden>
            <button id="craft-play" type="button" class="craft-play">Войти в мир</button>
            <button id="craft-drag" type="button" title="Играть без захвата указателя">Без захвата мыши</button>
            <button id="craft-lock" type="button" title="Обычный захват; в Firefox на Wayland мелкие движения могут теряться" hidden>Обычный захват</button>
            <button id="craft-settings" type="button" aria-controls="craft-settings-panel">Настройки</button>
            <button id="craft-spawn" type="button" title="Вернуться к начальной точке, не меняя мир">К точке старта</button>
            <button id="craft-chat-open" type="button" aria-controls="craft-chat">Чат</button>
            <button id="craft-leave" type="button">Выйти с сервера</button>
          </div>
          <div class="craft-menu-actions craft-tab-exit">
            <button type="button" data-window-action="exit-tab-view" title="Вернуться в окно (F8)">Вернуться в окно</button>
          </div>
          <p class="craft-controls-help craft-firefox-help" hidden>Если при захвате пропадают мелкие движения, выберите «Без захвата мыши» для точного перетаскивания.</p>
          <p id="craft-control-help" class="craft-controls-help"><kbd>WASD</kbd> ходить · <kbd>Мышь</kbd> обзор<br>Держите <kbd>Пробел</kbd> для серии прыжков. Для разгона поворачивайте с <kbd>A</kbd> / <kbd>D</kbd> в воздухе.<br>Добыть: держите <kbd>ЛКМ</kbd> / <kbd>F</kbd> · Поставить: <kbd>ПКМ</kbd> / <kbd>E</kbd><br><kbd>1–7</kbd> блоки · <kbd>8</kbd> монтировка · <kbd>Esc</kbd> пауза · <kbd>Tab</kbd> игроки · <kbd>T</kbd> чат</p>
        </div>
        <div id="craft-settings-panel" class="craft-card craft-settings" hidden>
          <h2 id="craft-settings-title">Настройки</h2>
          <div class="craft-fov-heading">
            <label for="craft-fov">Угол обзора (FOV)</label>
            <output for="craft-fov" aria-hidden="true">${DEFAULT_FOV}°</output>
          </div>
          <input id="craft-fov" type="range" min="${MIN_FOV}" max="${MAX_FOV}" step="1" value="${DEFAULT_FOV}" aria-describedby="craft-fov-help">
          <div class="craft-fov-bounds" aria-hidden="true"><span>${MIN_FOV}°</span><span>${MAX_FOV}°</span></div>
          <p id="craft-fov-help">Горизонтальный угол обзора. Панорама включается только выше ${PANORAMA_THRESHOLD}°.</p>
          <div class="craft-menu-actions">
            <button id="craft-settings-back" class="craft-play" type="button">Назад</button>
            <button id="craft-fov-reset" type="button">Сбросить до ${DEFAULT_FOV}°</button>
          </div>
        </div>
      </section>
  </div>`;

export type ConnectionState = 'idle' | 'connecting' | 'online';
interface MenuOptions {
  mode: ControlMode;
  connection: ConnectionState;
  played: boolean;
  graphicsError: string | null;
  message: string;
  touch: boolean;
  dead: boolean;
}

export function createCraftView(body: HTMLElement, mouse: CraftMouseProfile) {
  body.innerHTML = markup;
  const root = requireElement(body, '.craft-shell');
  const canvas = requireElement<HTMLCanvasElement>(root, '#craft-canvas');
  const menu = requireElement(root, '.craft-menu');
  const pauseCard = requireElement(menu, '.craft-pause-card');
  const settingsPanel = requireElement(menu, '#craft-settings-panel');
  const fov = requireElement<HTMLInputElement>(settingsPanel, '#craft-fov');
  const fovValue = requireElement<HTMLOutputElement>(settingsPanel, 'output');
  const fovReset = requireElement<HTMLButtonElement>(settingsPanel, '#craft-fov-reset');
  const settingsBack = requireElement<HTMLButtonElement>(settingsPanel, '#craft-settings-back');
  const title = requireElement(menu, '#craft-menu-title');
  const message = requireElement(menu, '.craft-message');
  const notice = requireElement(menu, '.craft-notice');
  const form = requireElement<HTMLFormElement>(menu, '#craft-join');
  const nickname = requireElement<HTMLInputElement>(form, '#craft-nickname');
  const connect = requireElement<HTMLButtonElement>(form, 'button');
  const actions = requireElement(menu, '.craft-menu-actions');
  const play = requireElement<HTMLButtonElement>(actions, '#craft-play');
  const drag = requireElement<HTMLButtonElement>(actions, '#craft-drag');
  const lock = requireElement<HTMLButtonElement>(actions, '#craft-lock');
  const settings = requireElement<HTMLButtonElement>(actions, '#craft-settings');
  const firefoxHelp = requireElement(menu, '.craft-firefox-help');
  const spawn = requireElement<HTMLButtonElement>(actions, '#craft-spawn');
  const leave = requireElement<HTMLButtonElement>(actions, '#craft-leave');
  const help = requireElement(menu, '#craft-control-help');
  const touchControls = requireElement(root, '.craft-touch');
  const moveButtons = [...touchControls.querySelectorAll<HTMLButtonElement>('[data-craft-move]')];
  const actionButtons = [...touchControls.querySelectorAll<HTMLButtonElement>('[data-craft-touch]')];
  const inventory = requireElement(root, '.craft-inventory');
  const hotbar = requireElement(root, '.craft-hotbar');
  const tool = requireElement<HTMLButtonElement>(root, '.craft-tool-slot');
  const health = requireElement(root, '.craft-health');
  const hpMeter = requireElement<HTMLMeterElement>(health, 'meter');
  const hpLabel = requireElement(health, '.craft-hp');
  const pauseButton = requireElement<HTMLButtonElement>(root, '.craft-pause');
  const roster = createCraftRoster(root);
  const chat = createCraftChat(root);
  const slots = Array.from({ length: HOTBAR_SLOTS }, (_, index) => {
    const button = document.createElement('button');
    const key = String(index + 1);
    button.type = 'button';
    button.dataset.slot = key;
    const block = document.createElement('span');
    block.className = 'craft-swatch';
    block.setAttribute('aria-hidden', 'true');
    const number = document.createElement('span');
    number.className = 'craft-slot-number';
    number.setAttribute('aria-hidden', 'true');
    number.textContent = key;
    const count = document.createElement('span');
    count.className = 'craft-slot-count';
    count.setAttribute('aria-hidden', 'true');
    button.append(block, number, count);
    hotbar.append(button);
    return { index, key, button, swatch: block, count };
  });
  const slotButtons = [...slots.map(slot => slot.button), tool];
  function syncMode({ mode, connection, played, graphicsError, message: status, touch, dead }: MenuOptions): void {
    const playing = mode === 'locked' || mode === 'drag';
    const showingSettings = mode === 'settings';
    root.dataset.mode = mode;
    root.dataset.connection = connection;
    root.dataset.dead = String(dead);
    inventory.inert = !playing;
    menu.hidden = playing || mode === 'chat';
    pauseCard.hidden = showingSettings;
    settingsPanel.hidden = !showingSettings;
    menu.setAttribute('aria-labelledby', showingSettings ? 'craft-settings-title' : 'craft-menu-title');
    pauseButton.hidden = touchControls.hidden = mode !== 'drag' || !touch;
    roster.setTouchToggle(mode === 'drag' && touch);
    const pending = mode === 'pending';
    const connecting = connection === 'connecting';
    const connected = connection === 'online';
    form.hidden = connected;
    actions.hidden = !connected;
    chat.sync({ online: connected, composing: mode === 'chat', showTouch: mode === 'drag' && touch });
    connect.disabled = connecting || graphicsError !== null;
    nickname.disabled = connecting;
    connect.textContent = connecting ? 'Подключение…' : 'Подключиться';
    play.hidden = dead;
    play.disabled = pending || graphicsError !== null || dead;
    drag.disabled = lock.disabled = play.disabled;
    settings.disabled = pending;
    spawn.disabled = pending || (graphicsError !== null && !dead);
    spawn.hidden = !played && !dead;
    spawn.textContent = dead ? 'Возродиться' : 'К точке старта';
    spawn.title = dead ? 'Восстановить здоровье, не теряя блоки' : 'Вернуться к начальной точке, не меняя мир';
    chat.menuButton.hidden = dead;
    chat.menuButton.disabled = pending || graphicsError !== null;
    title.textContent = dead ? 'Вы погибли' : graphicsError ? '3D недоступно' : played ? 'На паузе' : 'Havana Craft';
    message.textContent = dead ? 'Возродитесь, чтобы продолжить. Добытые блоки останутся в хотбаре.' : graphicsError ?? (status || (connected
      ? 'Вы в общем мире. Выберите способ управления.' : 'Введите никнейм, чтобы войти в общий мир.'));
    play.textContent = pending ? (mouse.preferRawLock ? 'Настраиваем мышь…' : 'Захватываем мышь…')
      : played ? 'Продолжить' : 'Войти в мир';
    drag.hidden = touch || dead;
    lock.hidden = touch || dead || !mouse.preferRawLock || typeof canvas.requestPointerLock !== 'function';
    firefoxHelp.hidden = dead || !connected || touch || !mouse.preciseDrag;
    help.hidden = dead;
    if (touch) help.textContent = 'Ведите пальцем по миру для обзора. Удерживайте «Добыть» или «Прыжок». Для установки выберите блок, для быстрой добычи — монтировку.';
  }

  function syncSelection(selected: number): void {
    slotButtons.forEach((button, index) => button.setAttribute('aria-pressed', String(index === selected)));
  }

  function syncFov(degrees: number): void {
    fov.valueAsNumber = degrees;
    fovValue.value = `${degrees}°`;
    fov.setAttribute('aria-valuetext', `${degrees}°`);
  }

  function syncSurvival(state: Survival | null): void {
    inventory.hidden = !state;
    if (state) {
      hpMeter.value = state.hp;
      hpMeter.setAttribute('aria-valuetext', `${state.hp} из ${MAX_HP}`);
      health.dataset.low = String(state.hp <= 6);
      hpLabel.textContent = `${state.hp}/${MAX_HP}`;
    }
    const disabled = !state || state.hp === 0;
    for (const { index, key, button, swatch, count } of slots) {
      const stack = state?.slots[index];
      const material = stack && BLOCK_PALETTE.find(({ id }) => id === stack.block);
      swatch.hidden = !material;
      if (stack && material) {
        button.dataset.block = String(stack.block);
        swatch.style.setProperty('--voxel-swatch', material.color);
        count.textContent = String(stack.count);
        button.title = `${key}: ${material.name} (${stack.count})`;
        button.setAttribute('aria-label', `Ячейка ${key}: ${material.name}, в запасе ${stack.count}`);
      } else {
        delete button.dataset.block;
        count.textContent = '';
        button.title = `${key}: Пусто`;
        button.setAttribute('aria-label', `Ячейка ${key}: пусто`);
      }
      button.disabled = disabled;
    }
    tool.disabled = disabled;
  }

  function syncNotice(text: string): void {
    notice.textContent = text;
    notice.hidden = !text;
  }

  return { stage: root, canvas, form, nickname, play, drag, lock, spawn, leave, slotButtons, pauseButton, moveButtons, actionButtons,
    settings, settingsBack, fov, fovReset, roster, chat, syncMode, syncSelection, syncSurvival, syncNotice, syncFov };
}
