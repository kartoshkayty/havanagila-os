import { eventElement, requireElement } from '../shared/dom';
import { clamp } from '../shared/math';
import { isAppId, type AppId } from './app-ids';

type WindowBounds = Pick<CSSStyleDeclaration, 'left' | 'top' | 'width' | 'height'>;

interface WindowState {
  element: HTMLElement;
  title: string;
  maximizeButton: HTMLButtonElement;
  tabButton: HTMLButtonElement | null;
  opened: boolean;
  positioned: boolean;
  restore: WindowBounds | null;
}

interface WindowDrag {
  id: AppId;
  pointerId: number;
  pointerX: number;
  pointerY: number;
  left: number;
  top: number;
}

interface WindowManagerOptions {
  desktop: HTMLElement;
  closeMenus: () => void;
  onNotice: (message: string) => void;
  onOpen?: (id: AppId, wasHidden: boolean) => void;
  onHide?: (id: AppId, closed: boolean) => void;
}

const dockExtras: readonly AppId[] = ['about', 'trash', 'paint', 'jump', 'dash', 'craft'];
const centeredGames = new Set<AppId>(['jump', 'dash', 'craft']);

export function createWindowManager({ desktop, closeMenus, onNotice, onOpen, onHide }: WindowManagerOptions) {
  const activeName = requireElement(document, '#active-app-name');
  const extraTasks = requireElement(document, '#extra-tasks');
  const showDesktopButton = requireElement<HTMLButtonElement>(document, '#show-desktop');
  const compact = window.matchMedia('(max-width: 640px)');
  const windows = new Map<AppId, WindowState>();
  for (const element of desktop.querySelectorAll<HTMLElement>('.app-window')) {
    if (!isAppId(element.id)) continue;
    const title = requireElement(element, `#${element.id}-title`).textContent ?? '';
    const maximizeButton = requireElement<HTMLButtonElement>(element, '[data-window-action="maximize"]');
    const tabButton = element.querySelector<HTMLButtonElement>('[data-window-action="tab-view"]');
    windows.set(element.id, { element, title, maximizeButton, tabButton, opened: false, positioned: false, restore: null });
  }
  let active: AppId | null = null;
  let tabView: AppId | null = null;
  let order: AppId[] = [];
  let hiddenGroup: AppId[] = [];
  let drag: WindowDrag | null = null;

  for (const id of dockExtras) {
    const state = windows.get(id);
    if (!state) continue;
    const button = document.createElement('button');
    button.className = 'dock-app';
    button.dataset.dock = id;
    button.hidden = true;
    button.setAttribute('aria-label', state.title);
    button.title = state.title;
    button.append(requireElement<SVGElement>(state.element, '.window-title svg').cloneNode(true));
    extraTasks.append(button);
  }
  const dockButtons = document.querySelectorAll<HTMLButtonElement>('.dock-app[data-dock]');

  function updateTasks(): void {
    for (const button of dockButtons) {
      const id = button.dataset.dock;
      const state = isAppId(id) ? windows.get(id) : undefined;
      if (!state) continue;
      const focused = !state.element.hidden && active === id;
      button.classList.toggle('running', state.opened);
      button.classList.toggle('active', state.opened && focused);
      button.setAttribute('aria-pressed', String(focused));
      if (extraTasks.contains(button)) button.hidden = !state.opened;
    }
    activeName.textContent = (active && windows.get(active)?.title) || 'Рабочий стол';
    extraTasks.querySelector('.dock-app.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function leaveTabView(restoreFocus = false): void {
    if (!tabView) return;
    const state = windows.get(tabView);
    const exitFocused = document.activeElement?.matches('[data-window-action="exit-tab-view"]');
    tabView = null;
    document.body.classList.remove('desktop-tab-view');
    if (!state) return;
    state.element.classList.remove('tab-view');
    state.element.setAttribute('aria-modal', 'false');
    state.tabButton?.setAttribute('aria-pressed', 'false');
    windows.forEach(keepInside);
    if (restoreFocus && exitFocused && !state.element.hidden) state.tabButton?.focus({ preventScroll: true });
  }

  function toggleTabView(id: AppId): void {
    const state = windows.get(id);
    if (!state?.tabButton || state.element.hidden) return;
    if (tabView === id) { leaveTabView(true); return; }
    leaveTabView();
    closeMenus();
    drag = null;
    const { element, tabButton } = state;
    const focused = document.activeElement;
    const preserveFocus = element.contains(focused) && !focused?.closest('[data-drag]');
    tabView = id;
    element.classList.add('tab-view');
    element.setAttribute('aria-modal', 'true');
    tabButton.setAttribute('aria-pressed', 'true');
    document.body.classList.add('desktop-tab-view');
    // In particular, keep the focused game canvas (and Pointer Lock) in place.
    focusWindow(id, !preserveFocus);
  }

  function focusWindow(id: AppId, moveFocus = false): void {
    const state = windows.get(id);
    if (!state || state.element.hidden) return;
    if (tabView && tabView !== id) leaveTabView();
    active = id;
    order = order.filter(name => name !== id).concat(id);
    windows.forEach(({ element }, name) => {
      element.classList.toggle('focused', name === id);
      element.style.zIndex = String(order.indexOf(name) + 10);
    });
    updateTasks();
    if (moveFocus) state.element.focus({ preventScroll: true });
  }

  function focusDesktop(): void {
    leaveTabView();
    active = null;
    windows.forEach(({ element }) => element.classList.remove('focused'));
    updateTasks();
  }

  function isVisible(id: AppId): boolean {
    return windows.get(id)?.element.hidden === false;
  }

  function focusTop(): void {
    const top = [...order].reverse().find(isVisible);
    if (top) focusWindow(top, true);
    else focusDesktop();
  }

  function keepInside({ element }: WindowState): void {
    if (tabView || element.hidden || element.classList.contains('maximized') || compact.matches) return;
    const x = Number.parseFloat(element.style.left) || 8;
    const y = Number.parseFloat(element.style.top) || 8;
    element.style.left = `${clamp(x, 8, desktop.clientWidth - element.offsetWidth - 8)}px`;
    element.style.top = `${clamp(y, 8, desktop.clientHeight - element.offsetHeight - 8)}px`;
  }

  function centerWindow(id: AppId, state: WindowState): void {
    const { element } = state;
    if (element.hidden) {
      state.positioned = false;
      return;
    }
    const offset = id === 'calculator' ? 90 : centeredGames.has(id) ? 0 : ([...windows.keys()].indexOf(id) - 2) * 22;
    element.style.left = `${Math.round((desktop.clientWidth - element.offsetWidth) / 2 + offset)}px`;
    element.style.top = `${Math.round((desktop.clientHeight - element.offsetHeight) / 2)}px`;
    state.positioned = true;
    keepInside(state);
  }

  function arrangeWindows(): void {
    leaveTabView();
    windows.forEach((state, id) => {
      const { element } = state;
      element.classList.remove('maximized');
      element.style.width = '';
      element.style.height = '';
      state.restore = null;
      centerWindow(id, state);
      state.maximizeButton.setAttribute('aria-label', 'Развернуть');
    });
    closeMenus();
    onNotice('Окна снова по центру.');
  }

  function openApp(id: string | undefined): void {
    if (!isAppId(id)) return;
    const state = windows.get(id);
    if (!state) return;
    if (tabView && tabView !== id) leaveTabView();
    const wasHidden = Boolean(state.element.hidden);
    state.opened = true;
    state.element.hidden = false;
    closeMenus();
    hiddenGroup = hiddenGroup.filter(name => name !== id);
    if (!state.positioned) centerWindow(id, state);
    keepInside(state);
    focusWindow(id, true);
    onOpen?.(id, wasHidden);
  }

  function hideWindow(id: AppId, close = false): void {
    const state = windows.get(id);
    if (!state) return;
    state.element.hidden = true;
    if (tabView === id) leaveTabView();
    if (close) state.opened = false;
    hiddenGroup = hiddenGroup.filter(name => name !== id);
    onHide?.(id, close);
    if (active === id) focusTop();
    else updateTasks();
  }

  function maximize(state: WindowState): void {
    const { element, maximizeButton } = state;
    const { style } = element;
    const maximized = element.classList.toggle('maximized');
    if (maximized) {
      state.restore = { left: style.left, top: style.top, width: style.width, height: style.height };
    } else {
      if (state.restore) Object.assign(style, state.restore);
      keepInside(state);
    }
    maximizeButton.setAttribute('aria-label', maximized ? 'Восстановить размер' : 'Развернуть');
  }

  function showDesktop(): void {
    closeMenus();
    const visible = order.filter(isVisible);
    if (visible.length) {
      visible.forEach(id => hideWindow(id));
      hiddenGroup = visible;
      showDesktopButton.focus();
    } else {
      const restore = hiddenGroup;
      hiddenGroup = [];
      restore.forEach(openApp);
    }
  }

  document.querySelectorAll<HTMLButtonElement>('[data-open]').forEach(button => {
    button.addEventListener('click', () => openApp(button.dataset.open));
  });
  dockButtons.forEach(button => button.addEventListener('click', () => {
    const id = button.dataset.dock;
    if (!isAppId(id)) return;
    if (isVisible(id) && active === id) hideWindow(id);
    else openApp(id);
  }));

  windows.forEach((state, id) => {
    const { element } = state;
    const handle = requireElement(element, '[data-drag]');
    element.addEventListener('pointerdown', () => focusWindow(id));
    element.addEventListener('focusin', () => {
      if (active !== id) focusWindow(id);
    });
    // The game's exit button is inserted after the desktop has mounted.
    element.addEventListener('click', event => {
      const button = eventElement(event.target)?.closest<HTMLButtonElement>('button[data-window-action]');
      if (!button || !element.contains(button)) return;
      switch (button.dataset.windowAction) {
        case 'maximize': if (tabView !== id) maximize(state); break;
        case 'minimize': hideWindow(id); break;
        case 'close': hideWindow(id, true); break;
        case 'tab-view': toggleTabView(id); break;
        case 'exit-tab-view': if (tabView === id) leaveTabView(true); break;
      }
    });
    handle.addEventListener('dblclick', event => {
      if (tabView !== id && !eventElement(event.target)?.closest('button')) maximize(state);
    });
    handle.addEventListener('pointerdown', event => {
      if (tabView === id || eventElement(event.target)?.closest('button') || event.button !== 0 ||
          element.classList.contains('maximized') || compact.matches) return;
      drag = {
        id, pointerId: event.pointerId, pointerX: event.clientX, pointerY: event.clientY,
        left: Number.parseFloat(element.style.left) || 0, top: Number.parseFloat(element.style.top) || 0,
      };
      handle.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    handle.addEventListener('pointermove', event => {
      if (!drag || drag.id !== id || drag.pointerId !== event.pointerId) return;
      element.style.left = `${drag.left + event.clientX - drag.pointerX}px`;
      element.style.top = `${drag.top + event.clientY - drag.pointerY}px`;
      keepInside(state);
    });
    function endDrag(event: PointerEvent): void {
      if (drag?.id === id && drag.pointerId === event.pointerId) drag = null;
    }
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
    handle.addEventListener('lostpointercapture', endDrag);
  });

  document.addEventListener('keydown', event => {
    if (event.key !== 'F8' || event.defaultPrevented || event.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !active) return;
    const state = windows.get(active);
    if (!state?.tabButton || state.element.hidden) return;
    event.preventDefault();
    if (!event.repeat) toggleTabView(active);
  });

  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(entries => {
      for (const { target } of entries) {
        const state = isAppId(target.id) ? windows.get(target.id) : undefined;
        if (state) keepInside(state);
      }
    });
    windows.forEach(({ element }) => observer.observe(element));
  }
  window.addEventListener('resize', () => {
    drag = null;
    windows.forEach(keepInside);
  });
  for (const id of ['show-desktop', 'launcher-desktop', 'context-hide']) {
    requireElement(document, `#${id}`).addEventListener('click', showDesktop);
  }
  for (const id of ['reset-windows', 'context-arrange']) {
    requireElement(document, `#${id}`).addEventListener('click', arrangeWindows);
  }
  updateTasks();

  return { openApp, focusDesktop, getActive: () => active, isVisible };
}
