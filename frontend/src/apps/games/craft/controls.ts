import { eventElement } from '../../../shared/dom';
import type { CraftMouseProfile } from './mouse-input';

export type ControlMode = 'menu' | 'settings' | 'pending' | 'locked' | 'drag' | 'chat';
type StartMode = 'auto' | 'drag' | 'standard';
const moveKeys = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'] as const;
type MoveKey = (typeof moveKeys)[number];
const navigationKeys: ReadonlySet<string> = new Set(moveKeys);
const dragThreshold = 4;

interface ControlOptions {
  windowElement: HTMLElement;
  canvas: HTMLCanvasElement;
  stage: HTMLElement;
  mouse: CraftMouseProfile;
  moveButtons: readonly HTMLButtonElement[];
  actionButtons: readonly HTMLButtonElement[];
  canRun(): boolean;
  onMode(mode: ControlMode, previous: ControlMode): void;
  onLook(dx: number, dy: number): void;
  onMine(held: boolean): void;
  onPlace(): void;
  onSlot(index: number): void;
  onScroll(direction: number): void;
  onRoster(visible: boolean): void;
}

interface LockRequest {
  raw: boolean;
  reportsErrorsByPromise: boolean;
  timeout: number;
}

interface LookDrag {
  id: number;
  precise: boolean;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  moved: boolean;
  action: 'mine' | 'place' | null;
}

export function createCraftControls({
  windowElement, canvas, stage, mouse, moveButtons, actionButtons, canRun, onMode, onLook, onMine, onPlace, onSlot, onScroll, onRoster,
}: ControlOptions) {
  const doc = windowElement.ownerDocument;
  const keys = new Set<string>();
  const touchKeys = new Map<number, string>();
  const mineInputs = new Set<string | number>();
  let drag: LookDrag | null = null;
  let mode: ControlMode = 'menu';
  let jumpQueued = false;
  let lockRequest: LockRequest | null = null;
  let resumeDragAfterChat = false;

  function setMode(next: ControlMode): void {
    if (mode === next) return;
    const previous = mode;
    mode = next;
    onMode(mode, previous);
  }

  function playing(): boolean {
    return mode === 'locked' || mode === 'drag';
  }

  function mineInput(source: string | number, pressed: boolean): void {
    const wasHeld = mineInputs.size > 0;
    if (pressed) mineInputs.add(source);
    else mineInputs.delete(source);
    const held = mineInputs.size > 0;
    if (held !== wasHeld) onMine(held);
  }

  function dropInput(): void {
    keys.clear();
    touchKeys.clear();
    if (mineInputs.size) {
      mineInputs.clear();
      onMine(false);
    }
    jumpQueued = false;
    onRoster(false);
    const lastDrag = drag;
    drag = null;
    if (lastDrag && canvas.hasPointerCapture(lastDrag.id)) canvas.releasePointerCapture(lastDrag.id);
  }

  function releaseLock(): void {
    if (doc.pointerLockElement === canvas) doc.exitPointerLock();
  }

  function clearLockRequest(): void {
    if (!lockRequest) return;
    window.clearTimeout(lockRequest.timeout);
    lockRequest = null;
  }

  function pause(): void {
    clearLockRequest();
    resumeDragAfterChat = false;
    dropInput();
    setMode('menu');
    releaseLock();
  }

  function openSettings(): void {
    if (mode === 'menu') setMode('settings');
  }

  function closeSettings(): void {
    if (mode === 'settings') setMode('menu');
  }

  function openChat(): boolean {
    if (mode === 'chat' || mode === 'pending' || mode === 'settings' || !canRun()) return false;
    resumeDragAfterChat = mode === 'drag';
    dropInput();
    setMode('chat');
    releaseLock();
    return true;
  }

  function closeChat(): void {
    if (mode !== 'chat') return;
    const resumeDrag = resumeDragAfterChat && canRun();
    resumeDragAfterChat = false;
    // A browser can deny immediate pointer recapture after unlocking. Return
    // captured-mouse players to the menu, where a fresh click resumes control.
    if (resumeDrag) activate('drag');
    else setMode('menu');
  }

  function activate(next: 'locked' | 'drag'): void {
    if (!canRun()) { pause(); return; }
    clearLockRequest();
    canvas.focus({ preventScroll: true });
    setMode(next);
  }

  function lockFailed(request: LockRequest): void {
    if (mode !== 'pending' || lockRequest !== request) return;
    if (doc.pointerLockElement === canvas) { activate('locked'); return; }
    // Unsupported raw movement does not imply that ordinary pointer lock is unavailable.
    if (request.raw) requestLock(false);
    else activate('drag');
  }

  function requestLock(raw: boolean): void {
    clearLockRequest();
    const request: LockRequest = { raw, reportsErrorsByPromise: false, timeout: 0 };
    lockRequest = request;
    request.timeout = window.setTimeout(() => lockFailed(request), 1300);
    try {
      // Invoke within the user's gesture. Older browsers return void and only
      // signal failure with an event. Gecko fires both for promise-based locks.
      const result = raw ? canvas.requestPointerLock({ unadjustedMovement: true }) : canvas.requestPointerLock();
      if (result !== undefined) {
        request.reportsErrorsByPromise = true;
        void result.catch(() => lockFailed(request));
      }
    } catch { lockFailed(request); }
  }

  function start(preference: StartMode): void {
    if (mode !== 'menu' || !canRun()) return;
    const raw = preference === 'auto' && mouse.preferRawLock;
    if (preference === 'drag' || typeof canvas.requestPointerLock !== 'function') {
      activate('drag');
      return;
    }
    canvas.focus({ preventScroll: true });
    setMode('pending');
    requestLock(raw);
  }

  doc.addEventListener('pointerlockchange', () => {
    if (doc.pointerLockElement === canvas) {
      if (mode === 'pending') activate('locked');
      else if (mode !== 'locked') releaseLock(); // A late grant after a pause or fallback.
    } else if (mode === 'locked') pause();
  });
  doc.addEventListener('pointerlockerror', () => {
    if (lockRequest && !lockRequest.reportsErrorsByPromise) lockFailed(lockRequest);
  });
  doc.addEventListener('mousemove', event => {
    if (mode === 'locked' && doc.pointerLockElement === canvas && canRun()) onLook(event.movementX, event.movementY);
  });
  doc.addEventListener('mousedown', event => {
    if (mode !== 'locked' || doc.pointerLockElement !== canvas || !canRun()) return;
    if (event.button === 0 || event.button === 2) {
      event.preventDefault();
      if (event.button === 0) mineInput('mouse', true);
      else onPlace();
    }
  });
  doc.addEventListener('mouseup', event => { if (event.button === 0) mineInput('mouse', false); });
  doc.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing) return;
    if (mode === 'settings') {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeSettings();
      }
      return;
    }
    if (!canRun()) return;
    if (mode === 'chat') {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeChat();
      }
      return;
    }
    if (mode === 'menu') return;
    if (event.code === 'Escape' || event.key === 'Escape') {
      event.preventDefault();
      pause();
      return;
    }
    if (!playing() || event.ctrlKey || event.metaKey || event.altKey ||
        eventElement(event.target)?.closest('input,textarea,select,[contenteditable="true"]')) return;
    if (event.code === 'KeyT' || (event.key === 'Enter' && !eventElement(event.target)?.closest('button'))) {
      event.preventDefault();
      if (!event.repeat) openChat();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      onRoster(true);
    } else if (navigationKeys.has(event.code)) {
      event.preventDefault();
      keys.add(event.code);
    } else if (event.code === 'Space' && !eventElement(event.target)?.closest('button')) {
      event.preventDefault();
      if (!event.repeat) {
        keys.add('Space');
        jumpQueued = true;
      }
    } else if (event.code === 'KeyF' || event.code === 'KeyE') {
      event.preventDefault();
      if (!event.repeat) {
        if (event.code === 'KeyF') mineInput('key', true);
        else onPlace();
      }
    } else if (/^(Digit|Numpad)[1-8]$/.test(event.code)) {
      event.preventDefault();
      onSlot(Number(event.code.at(-1)) - 1);
    }
  });
  doc.addEventListener('keyup', event => {
    keys.delete(event.code);
    if (event.code === 'KeyF') mineInput('key', false);
    if (event.key === 'Tab' && playing()) {
      event.preventDefault();
      onRoster(false);
    }
  });
  function pauseOutside(event: Event): void {
    if (mode !== 'menu' && !windowElement.contains(eventElement(event.target))) pause();
  }
  doc.addEventListener('pointerdown', pauseOutside, true);
  doc.addEventListener('focusin', pauseOutside);
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) pause(); });
  window.addEventListener('blur', pause);

  stage.addEventListener('contextmenu', event => { if (playing()) event.preventDefault(); });
  stage.addEventListener('wheel', event => {
    if (!playing() || !canRun() || event.ctrlKey || !event.deltaY) return;
    event.preventDefault();
    onScroll(Math.sign(event.deltaY));
  }, { passive: false });

  canvas.addEventListener('pointerdown', event => {
    if (mode !== 'drag' || drag || !canRun() || event.button > 2 ||
        (event.pointerType !== 'touch' && !event.isPrimary)) return;
    event.preventDefault();
    const action = event.pointerType === 'touch' ? null : event.button === 0 ? 'mine' : event.button === 2 ? 'place' : null;
    canvas.focus({ preventScroll: true });
    drag = { id: event.pointerId, precise: mouse.preciseDrag && event.pointerType === 'mouse',
      startX: event.clientX, startY: event.clientY, lastX: event.clientX, lastY: event.clientY, moved: false, action };
    canvas.setPointerCapture(event.pointerId);
    if (action === 'mine') mineInput(event.pointerId, true);
  });

  function dragLook(current: LookDrag, x: number, y: number): void {
    if (!current.precise && !current.moved && Math.hypot(x - current.startX, y - current.startY) < dragThreshold) return;
    const dx = x - current.lastX;
    const dy = y - current.lastY;
    if (!dx && !dy) return;
    if (!current.moved && current.action === 'mine') mineInput(current.id, false);
    current.moved = true;
    current.lastX = x;
    current.lastY = y;
    onLook(dx, dy);
  }

  canvas.addEventListener('pointermove', event => {
    if (mode !== 'drag' || !drag || event.pointerId !== drag.id) return;
    dragLook(drag, event.clientX, event.clientY);
  });
  canvas.addEventListener('pointerup', event => {
    if (mode !== 'drag' || !drag || event.pointerId !== drag.id) return;
    const current = drag;
    drag = null;
    mineInput(current.id, false);
    // A very short gesture may provide its last coordinates on pointerup only.
    if (current.precise) dragLook(current, event.clientX, event.clientY);
    if (!current.moved && current.action === 'place' && Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < dragThreshold) {
      onPlace();
    }
  });
  function cancelDrag(event: PointerEvent): void {
    if (drag?.id !== event.pointerId) return;
    mineInput(drag.id, false);
    drag = null;
  }
  canvas.addEventListener('pointercancel', cancelDrag);
  canvas.addEventListener('lostpointercapture', cancelDrag);

  function holdTouch(button: HTMLButtonElement, key: string): void {
    button.addEventListener('pointerdown', event => {
      if (mode !== 'drag' || event.button !== 0 || !canRun()) return;
      event.preventDefault();
      touchKeys.set(event.pointerId, key);
      if (key === 'Space') jumpQueued = true;
      button.setPointerCapture(event.pointerId);
    });
    function release(event: PointerEvent): void { touchKeys.delete(event.pointerId); }
    button.addEventListener('pointerup', release);
    button.addEventListener('pointercancel', release);
    button.addEventListener('lostpointercapture', release);
  }
  for (const button of moveButtons) {
    const key = button.dataset.craftMove;
    if (key) holdTouch(button, key);
  }
  for (const button of actionButtons) {
    if (button.dataset.craftTouch === 'break') {
      button.addEventListener('pointerdown', event => {
        if (mode !== 'drag' || event.button !== 0 || !canRun()) return;
        event.preventDefault();
        button.setPointerCapture(event.pointerId);
        mineInput(event.pointerId, true);
      });
      function release(event: PointerEvent): void { mineInput(event.pointerId, false); }
      button.addEventListener('pointerup', release);
      button.addEventListener('pointercancel', release);
      button.addEventListener('lostpointercapture', release);
      button.addEventListener('keydown', event => {
        if (mode !== 'drag' || !canRun() || (event.key !== ' ' && event.key !== 'Enter')) return;
        event.preventDefault();
        if (!event.repeat) mineInput('button', true);
      });
      button.addEventListener('keyup', event => {
        if (event.key === ' ' || event.key === 'Enter') mineInput('button', false);
      });
      button.addEventListener('blur', () => mineInput('button', false));
      continue;
    }
    const action = button.dataset.craftTouch;
    if (action === 'jump') holdTouch(button, 'Space');
    button.addEventListener('click', event => {
      if (mode !== 'drag' || !canRun()) return;
      if (action === 'jump' && event.detail === 0) jumpQueued = true; // Keyboard or assistive activation.
      else if (action === 'place') onPlace();
    });
  }

  function sample(seconds: number) {
    function pressed(key: MoveKey | 'Space'): number {
      if (keys.has(key)) return 1;
      for (const held of touchKeys.values()) if (held === key) return 1;
      return 0;
    }
    const yaw = pressed('ArrowRight') - pressed('ArrowLeft');
    const pitch = pressed('ArrowDown') - pressed('ArrowUp');
    if (yaw || pitch) onLook(yaw * 650 * seconds, pitch * 650 * seconds);
    const input = { forward: pressed('KeyW') - pressed('KeyS'), strafe: pressed('KeyD') - pressed('KeyA'), jump: jumpQueued || !!pressed('Space') };
    if (seconds > 0) jumpQueued = false;
    return input;
  }

  return { getMode: () => mode, playing, pause, sample, start, openChat, closeChat, openSettings, closeSettings };
}
