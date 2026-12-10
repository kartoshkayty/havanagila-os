import { eventElement } from '../../shared/dom';
import { PAPER_COLOR, drawDot, drawSegment, drawShape, pointOnCanvas, whiteCanvas } from './drawing';
import type { Point } from './drawing';
import { createPaintHistory } from './history';
import { isFreehand, supportsFill, tools } from './tools';
import type { PaintTool, ToolId } from './tools';
import { START_COLOR, START_SIZE, START_STAR_SIZE, createPaintView } from './view';

export interface PaintAppOptions {
  windowElement?: HTMLElement | null;
  onNotice?: (message: string) => void;
}

export interface PaintApp {
  cancelGesture(): void;
  destroy(): void;
}

interface Gesture {
  id: number;
  start: Point;
  last: Point;
  clientX: number;
  clientY: number;
  displayWidth: number;
  displayHeight: number;
  dragged: boolean;
  tool: ToolId;
  color: string;
  size: number;
  starSize: number;
  fill: boolean;
}

const instances = new WeakMap<HTMLElement, PaintApp>();
const PNG_FAILURE = 'Не удалось подготовить PNG. Попробуйте ещё раз.';

export function createPaintApp(
  { windowElement: candidate, onNotice = () => {} }: PaintAppOptions = {},
): PaintApp {
  if (!candidate || candidate.id !== 'paint') throw new Error('Paint requires the #paint window element.');
  const windowElement = candidate;
  const existing = instances.get(windowElement);
  if (existing) return existing;

  const body = windowElement.querySelector('.window-body');
  if (!body) throw new Error('Paint requires a .window-body.');
  const view = createPaintView(body);
  const { root, canvas } = view;
  const context = canvas.getContext('2d', { willReadFrequently: true, alpha: false });
  if (!context) {
    root.remove();
    throw new Error('Canvas 2D is unavailable.');
  }
  const ctx = context;
  const history = createPaintHistory(ctx);
  const listeners = new AbortController();
  const { signal } = listeners;
  const downloadURLs = new Map<string, number>();

  let selectedTool: PaintTool = tools[0];
  let color: string = START_COLOR;
  let size = START_SIZE;
  let starSize = START_STAR_SIZE;
  let fill = false;
  let gesture: Gesture | null = null;
  let destroyed = false;
  let exporting = false;

  function sync() {
    const drawing = gesture !== null;
    view.undo.disabled = !history.canUndo || drawing;
    view.redo.disabled = !history.canRedo || drawing;
    view.clear.disabled = history.blank || drawing;
    view.save.disabled = exporting || drawing;
    view.starInput.disabled = selectedTool.id !== 'star';
    view.fillInput.disabled = !supportsFill(selectedTool.id);
    view.toolButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.paintTool === selectedTool.id)));
    view.swatches.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.paintColor === color)));
    canvas.dataset.tool = selectedTool.id;
    view.hint.textContent = selectedTool.hint;
  }

  function release(pointerId: number) {
    if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
  }

  function cancelGesture() {
    if (!gesture || destroyed) return;
    const { id } = gesture;
    gesture = null;
    history.restore();
    release(id);
    sync();
  }

  function selectTool(tool: PaintTool) {
    cancelGesture();
    selectedTool = tool;
    sync();
  }

  function travel(direction: -1 | 1) {
    cancelGesture();
    if (history.travel(direction)) sync();
  }

  function draw(current: Gesture, end: Point, initial: boolean) {
    if (isFreehand(current.tool)) {
      if (initial) drawDot(ctx, end, current);
      else drawSegment(ctx, current.last, end, current);
    } else {
      history.restore();
      drawShape(ctx, current.tool, current.start, end, current);
    }
  }

  function updateGesture(event: PointerEvent) {
    const current = gesture;
    if (!current || event.pointerId !== current.id) return;
    const p = pointOnCanvas(canvas, event);
    if (Math.hypot(event.clientX - current.clientX, event.clientY - current.clientY) >= 3) current.dragged = true;
    draw(current, p, false);
    current.last = p;
  }

  function pointerDown(event: PointerEvent) {
    if (gesture || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    canvas.focus({ preventScroll: true });
    const p = pointOnCanvas(canvas, event);
    const rect = canvas.getBoundingClientRect();
    gesture = {
      id: event.pointerId,
      start: p,
      last: p,
      clientX: event.clientX,
      clientY: event.clientY,
      displayWidth: rect.width,
      displayHeight: rect.height,
      dragged: false,
      tool: selectedTool.id,
      color: selectedTool.id === 'eraser' ? PAPER_COLOR : color,
      size,
      starSize,
      fill,
    };
    canvas.setPointerCapture(event.pointerId);
    draw(gesture, p, true);
    sync();
  }

  function pointerMove(event: PointerEvent) {
    if (!gesture || gesture.id !== event.pointerId) return;
    event.preventDefault();
    const samples = isFreehand(gesture.tool) ? event.getCoalescedEvents?.() : undefined;
    if (samples?.length) samples.forEach(updateGesture);
    else updateGesture(event);
  }

  function pointerUp(event: PointerEvent) {
    if (!gesture || gesture.id !== event.pointerId) return;
    updateGesture(event);
    gesture = null;
    release(event.pointerId);
    history.commit();
    sync();
  }

  function cancelPointer(event: PointerEvent) {
    if (gesture?.id === event.pointerId) cancelGesture();
  }

  function savePNG() {
    if (exporting || gesture) return;
    exporting = true;
    sync();
    function finish(blob: Blob | null) {
      if (destroyed) return;
      exporting = false;
      sync();
      if (!blob) {
        onNotice(PNG_FAILURE);
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `havanagila-paint-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
      link.hidden = true;
      root.append(link);
      link.click();
      link.remove();
      const timer = window.setTimeout(() => {
        URL.revokeObjectURL(url);
        downloadURLs.delete(url);
      }, 60_000);
      downloadURLs.set(url, timer);
      onNotice('Рисунок подготовлен для скачивания');
    }
    try {
      canvas.toBlob(finish, 'image/png');
    } catch {
      exporting = false;
      sync();
      onNotice(PNG_FAILURE);
    }
  }

  function keyDown(event: KeyboardEvent) {
    if (destroyed || windowElement.hidden || !windowElement.contains(document.activeElement) || !windowElement.getClientRects().length) return;
    if (windowElement.classList.contains('app-window') && !windowElement.classList.contains('focused')) return;
    if (eventElement(event.target)?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    if (event.key === 'Escape' && gesture) {
      event.preventDefault();
      cancelGesture();
      return;
    }
    if (event.altKey) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      if (key === 'z' || key === 'y') {
        event.preventDefault();
        travel(key === 'y' || event.shiftKey ? 1 : -1);
      }
      return;
    }
    if (event.shiftKey || event.repeat) return;
    const tool = tools.find(item => item.shortcut.toLowerCase() === key);
    if (tool) {
      event.preventDefault();
      selectTool(tool);
    }
  }

  canvas.addEventListener('pointerdown', pointerDown, { signal });
  canvas.addEventListener('pointermove', pointerMove, { signal });
  canvas.addEventListener('pointerup', pointerUp, { signal });
  canvas.addEventListener('pointercancel', cancelPointer, { signal });
  canvas.addEventListener('lostpointercapture', cancelPointer, { signal });
  window.addEventListener('blur', cancelGesture, { signal });
  window.addEventListener('resize', cancelGesture, { signal });
  const resizeObserver = new ResizeObserver(() => {
    if (!gesture) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width !== gesture.displayWidth || rect.height !== gesture.displayHeight) cancelGesture();
  });
  resizeObserver.observe(canvas);
  const visibilityObserver = new MutationObserver(() => {
    if (gesture && (windowElement.hidden || !windowElement.getClientRects().length)) cancelGesture();
  });
  visibilityObserver.observe(windowElement, { attributes: true, attributeFilter: ['hidden', 'style', 'class'] });
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancelGesture(); }, { signal });

  view.toolButtons.forEach(button => button.addEventListener('click', () => {
    const tool = tools.find(item => item.id === button.dataset.paintTool);
    if (tool) selectTool(tool);
  }, { signal }));
  view.swatches.forEach(button => button.addEventListener('click', () => {
    const swatch = button.dataset.paintColor;
    if (swatch === undefined) return;
    cancelGesture();
    color = swatch;
    view.colorInput.value = color;
    sync();
  }, { signal }));
  view.colorInput.addEventListener('input', () => {
    cancelGesture();
    color = view.colorInput.value;
    sync();
  }, { signal });
  view.sizeInput.addEventListener('input', () => {
    size = Number(view.sizeInput.value);
    view.sizeOutput.value = `${size} px`;
  }, { signal });
  view.starInput.addEventListener('input', () => {
    starSize = Number(view.starInput.value);
    view.starOutput.value = `${starSize} px`;
  }, { signal });
  view.fillInput.addEventListener('change', () => { fill = view.fillInput.checked; }, { signal });
  view.undo.addEventListener('click', () => travel(-1), { signal });
  view.redo.addEventListener('click', () => travel(1), { signal });
  view.clear.addEventListener('click', () => {
    cancelGesture();
    if (window.confirm('Очистить весь холст? Это действие можно отменить.')) {
      whiteCanvas(ctx);
      history.commit();
      sync();
    }
  }, { signal });
  view.save.addEventListener('click', savePNG, { signal });
  document.addEventListener('keydown', keyDown, { signal });

  function destroy() {
    if (destroyed) return;
    cancelGesture();
    destroyed = true;
    listeners.abort();
    resizeObserver.disconnect();
    visibilityObserver.disconnect();
    for (const [url, timer] of downloadURLs) {
      window.clearTimeout(timer);
      URL.revokeObjectURL(url);
    }
    downloadURLs.clear();
    history.destroy();
    canvas.width = 0;
    canvas.height = 0;
    root.remove();
    instances.delete(windowElement);
  }

  const api: PaintApp = { cancelGesture, destroy };
  instances.set(windowElement, api);
  sync();
  return api;
}
