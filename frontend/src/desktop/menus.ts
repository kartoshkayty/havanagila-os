import { eventElement, requireElement } from '../shared/dom';
import { clamp } from '../shared/math';

export function createDesktopMenus(desktop: HTMLElement) {
  const launcher = requireElement(document, '#launcher');
  const startButton = requireElement<HTMLButtonElement>(document, '#start-button');
  const contextMenu = requireElement(document, '#context-menu');

  function close(): void {
    launcher.hidden = true;
    startButton.setAttribute('aria-expanded', 'false');
    contextMenu.hidden = true;
  }

  startButton.addEventListener('click', () => {
    const open = launcher.hidden;
    close();
    launcher.hidden = !open;
    startButton.setAttribute('aria-expanded', String(open));
  });

  document.addEventListener('pointerdown', event => {
    if (!eventElement(event.target)?.closest('#launcher,#start-button,#context-menu')) close();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && (!launcher.hidden || !contextMenu.hidden)) {
      close();
      startButton.focus();
      event.preventDefault();
    }
  });

  desktop.addEventListener('contextmenu', event => {
    if (eventElement(event.target)?.closest('.app-window,input,textarea')) return;
    event.preventDefault();
    close();
    contextMenu.hidden = false;
    contextMenu.style.left = `${clamp(event.clientX, 8, window.innerWidth - contextMenu.offsetWidth - 8)}px`;
    contextMenu.style.top = `${clamp(event.clientY, 8, window.innerHeight - contextMenu.offsetHeight - 70)}px`;
  });

  return { close, isLauncherOpen: () => !launcher.hidden };
}
