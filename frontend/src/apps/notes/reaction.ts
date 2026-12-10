import { eventElement, requireElement } from '../../shared/dom';
import { readStorage, writeStorage } from '../../shared/storage';

const STORAGE_KEY = 'havanagila-notes-reaction';
const INPUT_DELAY_MS = 420;
const REACTION_DURATION_MS = 2800;
const COOLDOWN_MS = 6000;

const countries = new Set(['израиль', 'израель', 'израил', 'израел', 'израэль', 'israel']);
const opinions = new Set([
  'плохой', 'плохая', 'плохое', 'плохие', 'плох', 'плохо', 'отстой', 'ужасный', 'ужасная', 'ужасен',
  'зло', 'ненавижу', 'bad', 'terrible', 'awful', 'sucks', 'hate',
]);
const fillers = new Set([
  'очень', 'просто', 'это', 'реально', 'совсем', 'довольно', 'такой', 'такая', 'самый', 'самая',
  'он', 'страна', 'is', 'so', 'very', 'really', 'totally', 'a', 'i',
]);
const negatives = new Set(['не', 'нет', 'ни', 'not', 'never', 'dont', 'don’t', "don't"]);

/** Local, deterministic easter egg. It never modifies, uploads, or blocks notes. */
export function findNotesReaction(text: string): boolean {
  const normalized = String(text || '').normalize('NFKC').toLowerCase()
    .replace(/ё/g, 'е').replace(/[\u200B-\u200F\uFEFF]/g, '');
  for (const sentence of normalized.split(/[.!?;\n\r]+/)) {
    const tokens = sentence.match(/[а-яa-z]+(?:['’][a-z]+)?/g) ?? [];
    for (const [i, country] of tokens.entries()) {
      if (!countries.has(country)) continue;
      for (let j = Math.max(0, i - 4); j <= Math.min(tokens.length - 1, i + 4); j++) {
        const opinion = tokens[j];
        if (opinion === undefined || !opinions.has(opinion)) continue;
        const left = Math.min(i, j);
        const right = Math.max(i, j);
        if (tokens.slice(Math.max(0, left - 3), right + 1).some(token => negatives.has(token))) continue;
        if (tokens.slice(left + 1, right).every(token => fillers.has(token))) return true;
      }
    }
  }
  return false;
}

export interface NotesReactionOptions {
  textarea: HTMLTextAreaElement;
  notesWindow: HTMLElement;
  overlay: HTMLElement;
  setting: HTMLInputElement;
}

export interface NotesReaction {
  stop(): void;
  destroy(): void;
}

export function createNotesReaction({ textarea, notesWindow, overlay, setting }: NotesReactionOptions): NotesReaction {
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let enabled = readStorage(STORAGE_KEY) !== 'false';
  let armed = !findNotesReaction(textarea.value);
  let cooldownUntil = 0;
  let checkTimer = 0;
  let endTimer = 0;
  let frame = 0;
  let active = false;
  let sequence = 0;
  let composing = false;
  setting.checked = enabled;

  function stop() {
    window.clearTimeout(checkTimer);
    window.clearTimeout(endTimer);
    window.cancelAnimationFrame(frame);
    checkTimer = endTimer = frame = 0;
    active = false;
    overlay.hidden = true;
    document.body.classList.remove('notes-reaction-active');
  }

  function position() {
    if (!active) return;
    if (notesWindow.hidden || document.hidden) {
      stop();
      return;
    }
    const rect = notesWindow.getBoundingClientRect();
    const topbar = requireElement(document, '.menubar').getBoundingClientRect().bottom;
    const tray = requireElement(document, '.taskbar').getBoundingClientRect().top;
    const width = Math.min(284, window.innerWidth - 24);
    const height = 142;
    const left = Math.max(12, Math.min(rect.right - width - 12, window.innerWidth - width - 12));
    // Emerge above the titlebar when there is room; stay in view on small/maximized windows.
    const top = Math.max(topbar + 5, Math.min(rect.top - height + 12, tray - height - 5));
    overlay.style.left = `${left}px`;
    overlay.style.top = `${top}px`;
    overlay.style.width = `${width}px`;
    overlay.classList.toggle('reaction-inset', rect.top - height + 12 < topbar + 5);
    frame = window.requestAnimationFrame(position);
  }

  function fire() {
    if (active || !enabled || notesWindow.hidden || document.hidden) return;
    armed = false;
    cooldownUntil = performance.now() + COOLDOWN_MS;
    active = true;
    overlay.hidden = false;
    overlay.dataset.sequence = String(++sequence);
    document.body.classList.add('notes-reaction-active');
    requireElement(overlay, '[role="status"]').textContent =
      'Биби не согласен! Это только шутка — текст заметки не изменён.';
    position();
    endTimer = window.setTimeout(stop, REACTION_DURATION_MS);
  }

  function check() {
    checkTimer = 0;
    if (!enabled || composing || notesWindow.hidden || document.hidden) return;
    if (!findNotesReaction(textarea.value)) {
      armed = true;
      return;
    }
    if (!armed || active) return;
    const remaining = cooldownUntil - performance.now();
    if (remaining > 0) checkTimer = window.setTimeout(check, remaining + 20);
    else fire();
  }

  function queueCheck(inputIsComposing = false) {
    window.clearTimeout(checkTimer);
    if (inputIsComposing || composing) return;
    // Arm again as soon as the matching phrase disappears, including paste/undo.
    if (!findNotesReaction(textarea.value)) armed = true;
    if (enabled) checkTimer = window.setTimeout(check, INPUT_DELAY_MS);
  }

  function input(event: Event) {
    queueCheck('isComposing' in event && event.isComposing === true);
  }

  function compositionStart() {
    composing = true;
    window.clearTimeout(checkTimer);
  }

  function compositionEnd() {
    composing = false;
    queueCheck();
  }

  function settingChanged() {
    enabled = setting.checked;
    writeStorage(STORAGE_KEY, String(enabled));
    stop();
    armed = !findNotesReaction(textarea.value);
  }

  function visibilityChanged() {
    if (document.hidden) stop();
  }

  function escape(event: KeyboardEvent) {
    if (event.key === 'Escape' && active) {
      stop();
      event.preventDefault();
    }
  }

  function focusChanged(event: FocusEvent) {
    const appWindow = eventElement(event.target)?.closest('.app-window');
    if (active && appWindow && appWindow !== notesWindow) stop();
  }

  function motionChanged() {
    if (active) stop();
  }

  const observer = new MutationObserver(() => { if (notesWindow.hidden) stop(); });
  observer.observe(notesWindow, { attributes: true, attributeFilter: ['hidden'] });
  textarea.addEventListener('input', input);
  textarea.addEventListener('compositionstart', compositionStart);
  textarea.addEventListener('compositionend', compositionEnd);
  setting.addEventListener('change', settingChanged);
  document.addEventListener('visibilitychange', visibilityChanged);
  document.addEventListener('keydown', escape);
  document.addEventListener('focusin', focusChanged);
  window.addEventListener('pagehide', stop);
  motion.addEventListener('change', motionChanged);

  return {
    stop,
    destroy() {
      stop();
      observer.disconnect();
      textarea.removeEventListener('input', input);
      textarea.removeEventListener('compositionstart', compositionStart);
      textarea.removeEventListener('compositionend', compositionEnd);
      setting.removeEventListener('change', settingChanged);
      document.removeEventListener('visibilitychange', visibilityChanged);
      document.removeEventListener('keydown', escape);
      document.removeEventListener('focusin', focusChanged);
      window.removeEventListener('pagehide', stop);
      motion.removeEventListener('change', motionChanged);
    },
  };
}
