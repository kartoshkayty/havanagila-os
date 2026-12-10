import { ChatKind, type ChatEvent } from '../../../protocol/craft_pb';
import { requireElement } from '../../../shared/dom';
import { isNickname } from './preferences';

export const CHAT_LIMIT = 160;
const historyLimit = 64;

export const chatMarkup = `
  <section id="craft-chat" class="craft-chat" aria-label="Игровой чат" hidden>
    <header class="craft-chat-header"><strong>Общий чат</strong><button type="button" class="craft-chat-close" aria-label="Закрыть чат">×</button></header>
    <ol class="craft-chat-log" role="log" aria-label="Сообщения" aria-live="polite" aria-relevant="additions"></ol>
    <form class="craft-chat-compose">
      <input id="craft-chat-input" type="text" name="message" aria-label="Сообщение в чат" placeholder="Напишите сообщение…" maxlength="${CHAT_LIMIT * 2}" autocomplete="off" enterkeyhint="send">
      <button type="submit">Отправить</button>
    </form>
  </section>`;

export function chatText(value: string): string | null {
  // No line breaks, invisible bidi instructions, control codes or malformed UTF-16.
  if (/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ud800-\udfff]/u.test(value)) return null;
  const text = value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
  if (!text || [...text].length > CHAT_LIMIT) return null;
  return text;
}

export function createCraftChat(root: HTMLElement) {
  const panel = requireElement(root, '#craft-chat');
  const log = requireElement(panel, '.craft-chat-log');
  const form = requireElement<HTMLFormElement>(panel, '.craft-chat-compose');
  const input = requireElement<HTMLInputElement>(form, '#craft-chat-input');
  const closeButton = requireElement<HTMLButtonElement>(panel, '.craft-chat-close');
  const menuButton = requireElement<HTMLButtonElement>(root, '#craft-chat-open');
  const touchButton = requireElement<HTMLButtonElement>(root, '.craft-chat-touch');
  let open = false;

  function append(kind: string, text: string, author?: string): void {
    const atBottom = open && log.scrollHeight - log.clientHeight - log.scrollTop < 24;
    const line = document.createElement('li');
    line.className = 'craft-chat-row';
    line.dataset.kind = kind;
    if (author) {
      const label = document.createElement('b');
      label.textContent = `${author}: `;
      line.append(label);
    }
    line.append(document.createTextNode(text));
    log.append(line);
    if (log.childElementCount > historyLimit) log.firstElementChild?.remove();
    if (atBottom) log.scrollTop = log.scrollHeight;
  }

  function receive(event: ChatEvent): void {
    if (!isNickname(event.nickname)) return;
    switch (event.kind) {
      case ChatKind.MESSAGE: {
        const text = chatText(event.text);
        if (text) append('message', text, event.nickname);
        break;
      }
      case ChatKind.JOIN: append('join', `${event.nickname} вошёл в мир.`); break;
      case ChatKind.LEAVE: append('leave', `${event.nickname} вышел из мира.`); break;
    }
  }

  function sync(mode: { online: boolean; composing: boolean; showTouch: boolean }): void {
    const wasOpen = open;
    open = mode.online && mode.composing;
    panel.hidden = !open;
    touchButton.hidden = !mode.showTouch;
    if (open && !wasOpen) {
      input.focus({ preventScroll: true });
      log.scrollTop = log.scrollHeight;
    }
  }

  return {
    form, input, closeButton, menuButton, touchButton, receive, sync,
    warn(message: string): void { append('warning', message); },
    clear(): void { log.replaceChildren(); input.value = ''; },
  };
}
