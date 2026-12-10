import { requireElement } from '../shared/dom';
import { readStorage, writeStorage } from '../shared/storage';

export function createToast() {
  const toast = requireElement(document, '#toast');
  let timer: number | undefined;

  return (message: string): void => {
    toast.textContent = message;
    toast.classList.add('visible');
    window.clearTimeout(timer);
    timer = window.setTimeout(() => toast.classList.remove('visible'), 3200);
  };
}

export function mountDesktopPresentation(): void {
  const welcomeKey = 'havanagila-welcome-dismissed';
  const welcomeCard = requireElement(document, '#welcome-card');
  welcomeCard.hidden = readStorage(welcomeKey) === 'true';
  requireElement(document, '#dismiss-welcome').addEventListener('click', () => {
    welcomeCard.hidden = true;
    writeStorage(welcomeKey, 'true');
  });

  const themeKey = 'havanagila-evening';
  const themeButtons = document.querySelectorAll<HTMLButtonElement>('[data-theme]');
  function setTheme(evening: boolean): void {
    document.body.classList.toggle('evening', evening);
    themeButtons.forEach(button => {
      button.setAttribute('aria-pressed', String((button.dataset.theme === 'evening') === evening));
    });
    writeStorage(themeKey, String(evening));
  }
  setTheme(readStorage(themeKey) === 'true');
  themeButtons.forEach(button => button.addEventListener('click', () => setTheme(button.dataset.theme === 'evening')));

  const clock = requireElement<HTMLTimeElement>(document, '#clock');
  const widgetClock = requireElement<HTMLTimeElement>(document, '#widget-clock');
  const widgetWeekday = requireElement(document, '#widget-weekday');
  const widgetDate = requireElement(document, '#widget-date');
  function updateClock(): void {
    const now = new Date();
    const time = now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    for (const element of [clock, widgetClock]) {
      element.textContent = time;
      element.dateTime = now.toISOString();
    }
    clock.title = now.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
    widgetWeekday.textContent = now.toLocaleDateString('ru-RU', { weekday: 'long' });
    widgetDate.textContent = now.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  }

  if (window.matchMedia('(pointer:coarse)').matches) {
    requireElement(document, '.desktop-instructions').textContent = 'Коснитесь иконки, чтобы открыть приложение';
  }
  updateClock();
  window.setInterval(updateClock, 1000);
}
