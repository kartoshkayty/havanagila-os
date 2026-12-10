import { eventElement } from '../../shared/dom';
import { desktopPoint, dragOffset, intersectsIcon, selectionBounds } from './geometry';
import { emptyLayouts, layoutPosition, loadLayouts, measureDesktop, normalizePosition, saveLayouts } from './layout';
import type { DesktopGeometry, Point } from './layout';

const ICON_SELECTOR = '.desktop-icon[data-app]';
const instances = new WeakMap<HTMLElement, DesktopIcons>();

export interface DesktopIconsOptions {
  desktop?: HTMLElement | null;
  container?: Element | null;
  onOpen?: (id: string) => void;
  onBackground?: () => void;
  onNotice?: (message: string) => void;
}

export interface DesktopIcons {
  resetLayout(): void;
  clearSelection(): void;
  getSelection(): string[];
  cancelGesture(): void;
  destroy(): void;
}

interface Icon {
  element: HTMLElement;
  id: string;
  position: Point;
}

interface BaseGesture {
  pointerId: number;
  owner: HTMLElement;
  start: Point;
  previous: Set<Icon>;
  moved: boolean;
  touch: boolean;
}

type Gesture = BaseGesture & (
  | { type: 'icons'; icon: Icon; before: Map<Icon, Point>; collapse: boolean }
  | { type: 'rectangle'; toggle: boolean; add: boolean }
);

function restoreAttribute(element: Element, name: string, value: string | null) {
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
}

function focus(element: HTMLElement) {
  try { element.focus({ preventScroll: true }); }
  catch { element.focus(); }
}

function setPosition(icon: Icon, position: Point) {
  icon.position = position;
  icon.element.style.left = `${position.x}px`;
  icon.element.style.top = `${position.y}px`;
}

export function createDesktopIcons(options: DesktopIconsOptions = {}): DesktopIcons {
  const desktopElement = options.desktop ?? document.querySelector<HTMLElement>('#desktop');
  const containerElement = options.container ?? desktopElement?.querySelector('.desktop-icons');
  if (!desktopElement || !containerElement || !desktopElement.contains(containerElement)) {
    throw new TypeError('createDesktopIcons requires a desktop and its icon container');
  }
  const desktop = desktopElement;
  const container = containerElement;
  instances.get(desktop)?.destroy();

  const icons: Icon[] = [];
  const byId = new Map<string, Icon>();
  for (const element of container.querySelectorAll(ICON_SELECTOR)) {
    if (!(element instanceof HTMLElement)) continue;
    const id = element.getAttribute('data-app');
    if (id === null) continue;
    const icon = { element, id, position: { x: 0, y: 0 } };
    icons.push(icon);
    byId.set(id, icon);
  }
  const selected = new Set<Icon>();
  const originals = icons.map(({ element }) => ({
    element,
    style: element.getAttribute('style'),
    pressed: element.getAttribute('aria-pressed'),
    draggable: element.getAttribute('draggable'),
    selected: element.classList.contains('selected'),
  }));
  const oldTabIndex = desktop.getAttribute('tabindex');
  const hadDesktopClass = desktop.classList.contains('desktop-icons-enabled');
  const hadContainerClass = container.classList.contains('desktop-icons-managed');

  let gesture: Gesture | null = null;
  let destroyed = false;
  let resizeFrame = 0;
  let noticeSent = false;
  let suppressUntil = 0;
  let suppressedIcons = new Set<Icon>();
  let lastTouchOpen = -Infinity;

  const rectangle = document.createElement('div');
  rectangle.className = 'desktop-selection-rectangle';
  rectangle.setAttribute('aria-hidden', 'true');
  rectangle.hidden = true;
  desktop.classList.add('desktop-icons-enabled');
  container.classList.add('desktop-icons-managed');
  if (!desktop.hasAttribute('tabindex')) desktop.tabIndex = 0;
  desktop.appendChild(rectangle);

  function notice() {
    if (noticeSent || typeof options.onNotice !== 'function') return;
    noticeSent = true;
    options.onNotice('Не удалось сохранить расположение значков. Оно останется доступным до закрытия страницы.');
  }

  let layouts = emptyLayouts();
  let geometry: DesktopGeometry;

  function save() {
    if (!saveLayouts(layouts)) notice();
  }

  function renderLayout() {
    geometry = measureDesktop(desktop);
    const preferred = layouts[geometry.mode];
    icons.forEach((icon, index) => {
      icon.element.style.width = `${geometry.iconWidth}px`;
      icon.element.style.height = `${geometry.iconHeight}px`;
      setPosition(icon, layoutPosition(geometry, index, preferred.get(icon.id)));
    });
  }

  function updateSelection(next: Iterable<Icon>) {
    selected.clear();
    for (const icon of next) selected.add(icon);
    for (const icon of icons) {
      const active = selected.has(icon);
      icon.element.classList.toggle('selected', active);
      icon.element.setAttribute('aria-pressed', String(active));
    }
  }

  function iconAt(target: EventTarget | null): Icon | null {
    const element = eventElement(target)?.closest(ICON_SELECTOR);
    const id = element?.getAttribute('data-app');
    const icon = id == null ? undefined : byId.get(id);
    return icon && icon.element === element ? icon : null;
  }

  function backgroundAt(target: EventTarget | null): boolean {
    const element = eventElement(target);
    if (!element || !desktop.contains(element)) return false;
    // Only known decorative surfaces can start a rubber-band selection.
    return element === desktop || element === container || (
      element.closest('.desktop-watermark, .desktop-hint, .build-label, .clock-widget') !== null
      && element.closest('button,a,input,textarea,select,[contenteditable],.app-window,.welcome-card') === null
    );
  }

  function open(icon: Icon) {
    if (!destroyed && typeof options.onOpen === 'function') options.onOpen(icon.id);
  }

  function beginCapture(event: PointerEvent, owner: HTMLElement) {
    try { owner.setPointerCapture(event.pointerId); }
    catch { /* Window listeners remain a fallback. */ }
    document.documentElement.classList.add('desktop-icons-gesturing');
  }

  function pointerDown(event: PointerEvent) {
    if (destroyed || gesture || event.button !== 0 || event.isPrimary === false) return;
    const icon = iconAt(event.target);
    if (!icon && !backgroundAt(event.target)) return;

    const toggle = event.ctrlKey || event.metaKey;
    const add = event.shiftKey;
    const base: BaseGesture = {
      pointerId: event.pointerId,
      owner: icon?.element ?? desktop,
      start: desktopPoint(desktop, event),
      previous: new Set(selected),
      moved: false,
      touch: event.pointerType === 'touch',
    };
    if (icon) {
      focus(icon.element);
      const next = new Set(selected);
      if (toggle) {
        if (next.has(icon)) next.delete(icon);
        else next.add(icon);
      } else if (add) next.add(icon);
      else if (!next.has(icon)) {
        next.clear();
        next.add(icon);
      }
      updateSelection(next);
      gesture = {
        ...base,
        type: 'icons',
        icon,
        before: new Map(Array.from(selected, item => [item, item.position])),
        collapse: !toggle && !add,
      };
    } else {
      focus(desktop);
      if (!toggle && !add) updateSelection([]);
      gesture = { ...base, type: 'rectangle', toggle, add };
      if (typeof options.onBackground === 'function') options.onBackground();
    }

    // Keep native touch click generation; prevent browser selection for mouse/pen.
    if (!base.touch) event.preventDefault();
    if (gesture) beginCapture(event, gesture.owner);
  }

  function moveGesture(event: PointerEvent) {
    const current = gesture;
    if (!current || event.pointerId !== current.pointerId) return;
    const p = desktopPoint(desktop, event);
    const dx = p.x - current.start.x;
    const dy = p.y - current.start.y;
    if (!current.moved && Math.hypot(dx, dy) < (current.touch ? 9 : 5)) return;
    current.moved = true;
    if (event.cancelable) event.preventDefault();

    if (current.type === 'icons') {
      if (!current.before.size) return;
      const offset = dragOffset(current.before.values(), geometry, dx, dy);
      for (const [icon, position] of current.before) {
        icon.element.classList.add('desktop-icon-dragging');
        setPosition(icon, { x: position.x + offset.x, y: position.y + offset.y });
      }
      return;
    }

    const bounds = selectionBounds(current.start, p, geometry);
    rectangle.style.left = `${bounds.left}px`;
    rectangle.style.top = `${bounds.top}px`;
    rectangle.style.width = `${bounds.right - bounds.left}px`;
    rectangle.style.height = `${bounds.bottom - bounds.top}px`;
    rectangle.hidden = false;
    const next = new Set(current.toggle || current.add ? current.previous : []);
    for (const icon of icons) {
      if (!intersectsIcon(bounds, icon.position, geometry)) continue;
      if (current.toggle && next.has(icon)) next.delete(icon);
      else next.add(icon);
    }
    updateSelection(next);
  }

  function finish(cancelled: boolean) {
    const current = gesture;
    if (!current) return;
    gesture = null; // Capture loss can dispatch synchronously during release.
    rectangle.hidden = true;
    document.documentElement.classList.remove('desktop-icons-gesturing');
    for (const icon of icons) icon.element.classList.remove('desktop-icon-dragging');
    try {
      if (current.owner.hasPointerCapture(current.pointerId)) current.owner.releasePointerCapture(current.pointerId);
    } catch { /* Already released. */ }

    if (cancelled) {
      if (current.type === 'icons') {
        for (const [icon, position] of current.before) setPosition(icon, position);
      }
      updateSelection(current.previous);
    }
    if (current.type !== 'icons') return;
    if (current.moved) {
      suppressUntil = performance.now() + 500;
      suppressedIcons = new Set(current.before.keys());
      if (cancelled || !current.before.size) return;
      const preferred = layouts[geometry.mode];
      for (const icon of current.before.keys()) {
        preferred.set(icon.id, normalizePosition(geometry, icon.position, preferred.get(icon.id)));
      }
      save();
    } else if (!cancelled) {
      if (current.collapse) updateSelection([current.icon]);
      if (current.touch) {
        lastTouchOpen = performance.now();
        open(current.icon);
      }
    }
  }

  function pointerUp(event: PointerEvent) {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    moveGesture(event); // Account for a final movement without a pointermove.
    finish(false);
  }

  function cancelPointer(event: PointerEvent) {
    if (gesture && event.pointerId === gesture.pointerId) finish(true);
  }

  function suppressed(icon: Icon): boolean {
    return suppressedIcons.has(icon) && performance.now() < suppressUntil;
  }

  function click(event: MouseEvent) {
    const icon = iconAt(event.target);
    if (!icon) return;
    // Pointer selection is settled on pointerup. Consume generated touch clicks.
    event.preventDefault();
    event.stopPropagation();
    if (suppressed(icon)) return;
    // Assistive technology invokes a button without pointer events (detail 0).
    if (event.detail === 0) {
      updateSelection([icon]);
      open(icon);
    }
  }

  function doubleClick(event: MouseEvent) {
    const icon = iconAt(event.target);
    if (!icon) return;
    event.preventDefault();
    event.stopPropagation();
    if (!suppressed(icon) && performance.now() - lastTouchOpen >= 600) open(icon);
  }

  function keyDown(event: KeyboardEvent) {
    const target = event.target;
    const icon = iconAt(target);
    if (target !== desktop && target !== container && !icon) return;
    if (event.key === 'Escape') {
      if (gesture) finish(true);
      else updateSelection([]);
      event.preventDefault();
      event.stopPropagation();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
      updateSelection(icons);
      event.preventDefault();
      event.stopPropagation();
    } else if (event.key === 'Enter' && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (!selected.size && icon) updateSelection([icon]);
      for (const item of Array.from(selected)) open(item);
    } else if (event.key === ' ' && icon) {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const toggle = event.ctrlKey || event.metaKey;
      const next = new Set(toggle || event.shiftKey ? selected : []);
      if (toggle && next.has(icon)) next.delete(icon);
      else next.add(icon);
      updateSelection(next);
    }
  }

  function scheduleLayout() {
    if (destroyed) return;
    // Resizing never overwrites the preferred normalized positions in either layout.
    finish(true);
    if (!resizeFrame) {
      resizeFrame = window.requestAnimationFrame(() => {
        resizeFrame = 0;
        if (!destroyed) renderLayout();
      });
    }
  }

  function preventNative(event: Event) {
    if (iconAt(event.target) || gesture) event.preventDefault();
  }

  for (const { element } of icons) element.draggable = false;
  layouts = loadLayouts([...byId.keys()], notice);
  renderLayout();
  updateSelection([]);

  const listeners = new AbortController();
  const { signal } = listeners;
  desktop.addEventListener('pointerdown', pointerDown, { signal });
  window.addEventListener('pointermove', moveGesture, { passive: false, signal });
  window.addEventListener('pointerup', pointerUp, { signal });
  window.addEventListener('pointercancel', cancelPointer, { signal });
  window.addEventListener('lostpointercapture', cancelPointer, { signal });
  window.addEventListener('blur', () => finish(true), { signal });
  document.addEventListener('visibilitychange', () => { if (document.hidden) finish(true); }, { signal });
  desktop.addEventListener('click', click, { signal });
  desktop.addEventListener('dblclick', doubleClick, { signal });
  desktop.addEventListener('keydown', keyDown, { signal });
  // Escape also ends a capture if focus was moved programmatically mid-drag.
  window.addEventListener('keydown', event => {
    if (gesture && event.key === 'Escape') {
      finish(true);
      event.preventDefault();
    }
  }, { signal });
  desktop.addEventListener('dragstart', preventNative, { signal });
  desktop.addEventListener('selectstart', preventNative, { signal });
  window.addEventListener('resize', scheduleLayout, { signal });
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    if (desktop.clientWidth !== geometry.width || desktop.clientHeight !== geometry.height) scheduleLayout();
  }) : null;
  observer?.observe(desktop);

  const api: DesktopIcons = {
    resetLayout() {
      if (destroyed) return;
      finish(true);
      layouts = emptyLayouts();
      renderLayout();
      save();
    },
    clearSelection() {
      if (!destroyed) {
        finish(true);
        updateSelection([]);
      }
    },
    getSelection() {
      return icons.filter(icon => selected.has(icon)).map(icon => icon.id);
    },
    cancelGesture() { finish(true); },
    destroy() {
      if (destroyed) return;
      finish(true);
      destroyed = true;
      if (resizeFrame) window.cancelAnimationFrame(resizeFrame);
      observer?.disconnect();
      listeners.abort();
      rectangle.remove();
      if (!hadDesktopClass) desktop.classList.remove('desktop-icons-enabled');
      if (!hadContainerClass) container.classList.remove('desktop-icons-managed');
      restoreAttribute(desktop, 'tabindex', oldTabIndex);
      for (const { element, style, pressed, draggable, selected: wasSelected } of originals) {
        restoreAttribute(element, 'style', style);
        restoreAttribute(element, 'aria-pressed', pressed);
        restoreAttribute(element, 'draggable', draggable);
        element.classList.toggle('selected', wasSelected);
      }
      selected.clear();
      instances.delete(desktop);
    },
  };
  instances.set(desktop, api);
  return api;
}
