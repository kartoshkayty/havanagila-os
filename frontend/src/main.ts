import { mountCalculator } from './apps/calculator';
import { mountCalculatorMusic } from './apps/calculator/music';
import type { CraftGame } from './apps/games/craft';
import { createDashGame } from './apps/games/dash';
import { createJumpGame } from './apps/games/jump';
import { mountNotes } from './apps/notes';
import { createPaintApp } from './apps/paint';
import { createDesktopIcons } from './desktop/icons';
import { createDesktopMenus } from './desktop/menus';
import { createToast, mountDesktopPresentation } from './desktop/presentation';
import { createWindowManager } from './desktop/windows';
import { eventElement, requireElement } from './shared/dom';

const desktop = requireElement(document, '#desktop');
const iconContainer = requireElement(desktop, '.desktop-icons');
const calculatorWindow = requireElement(desktop, '#calculator');
const portraitImage = requireElement<HTMLImageElement>(calculatorWindow, '#dancer-head');
const toast = createToast();
const menus = createDesktopMenus(desktop);
const craftWindow = requireElement(desktop, '#craft');
let craft: CraftGame | undefined;
let craftLoading = false;

function openCraft(): void {
  if (craft) { craft.show(); return; }
  if (craftLoading) return;
  craftLoading = true;
  const body = requireElement(craftWindow, '.window-body');
  const status = document.createElement('p');
  status.className = 'craft-loading';
  status.setAttribute('role', 'status');
  status.textContent = 'Создаём блочный мир…';
  body.replaceChildren(status);
  void import('./apps/games/craft').then(({ createCraftGame }) => {
    craft = createCraftGame(craftWindow);
    craft.show();
  }).catch(() => {
    craft = undefined;
    status.textContent = 'Не удалось загрузить игру. Закройте окно и попробуйте снова.';
    body.replaceChildren(status);
  }).finally(() => { craftLoading = false; });
}

const windows = createWindowManager({
  desktop,
  closeMenus: menus.close,
  onNotice: toast,
  onOpen(id, wasHidden) {
    if (id === 'calculator' && wasHidden) void music.start();
    if (id === 'craft') openCraft();
  },
  onHide(id, closed) {
    switch (id) {
      case 'calculator': music.stop(); break;
      case 'paint': paint.cancelGesture(); break;
      case 'jump': jump.pause(); break;
      case 'dash': dash.pause(); break;
      case 'craft':
        if (closed) craft?.leave();
        else craft?.pause();
        break;
    }
  },
});

const icons = createDesktopIcons({
  desktop, container: iconContainer, onOpen: windows.openApp, onBackground: windows.focusDesktop, onNotice: toast,
});
iconContainer.addEventListener('pointerdown', event => {
  if (eventElement(event.target)?.closest('.desktop-icon')) windows.focusDesktop();
});
function resetIconLayout(): void {
  icons.resetLayout();
  menus.close();
  toast('Иконки расставлены по порядку.');
}
for (const id of ['reset-icons', 'context-icons']) {
  requireElement(document, `#${id}`).addEventListener('click', resetIconLayout);
}

const paint = createPaintApp({ windowElement: requireElement(desktop, '#paint'), onNotice: toast });
const jump = createJumpGame({ windowElement: requireElement(desktop, '#jump'), portraitImage, onNotice: toast });
const dash = createDashGame({
  windowElement: requireElement(desktop, '#dash'), portraitImage, onNotice: toast, onBeforePlay: () => music.stop(),
});
const music = mountCalculatorMusic({
  windowElement: calculatorWindow,
  openCalculator: () => { windows.openApp('calculator'); },
  onBeforePlay: dash.pause,
  onNotice: toast,
});

mountCalculator({
  windowElement: calculatorWindow,
  isActive: () => windows.getActive() === 'calculator',
  isLauncherOpen: menus.isLauncherOpen,
});
mountNotes({ windowElement: requireElement(desktop, '#notes'), openNotes: () => windows.openApp('notes'), onNotice: toast });
mountDesktopPresentation();
