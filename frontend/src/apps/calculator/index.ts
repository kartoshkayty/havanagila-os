import { eventElement, requireElement } from '../../shared/dom';
import { createCalculator } from './model';

interface CalculatorOptions {
  windowElement: HTMLElement;
  isActive: () => boolean;
  isLauncherOpen: () => boolean;
}

const keyboardAliases = new Map([
  ['Enter', '='], ['Escape', 'clear'], ['Backspace', 'backspace'], ['Delete', 'clear'], [',', '.'], ['%', 'percent'],
]);

export function mountCalculator({ windowElement, isActive, isLauncherOpen }: CalculatorOptions): void {
  const calculator = createCalculator();
  const display = requireElement<HTMLOutputElement>(windowElement, '#display');
  const expression = requireElement(windowElement, '#expression');
  const operators = windowElement.querySelectorAll<HTMLButtonElement>('.operator');

  function press(key: string): void {
    const state = calculator.input(key);
    display.textContent = state.value;
    display.style.fontSize = state.value.length > 10 ? '29px' : '43px';
    expression.textContent = state.expression;
    operators.forEach(button => button.classList.toggle('selected', button.dataset.key === state.operation));
  }

  windowElement.querySelectorAll<HTMLButtonElement>('[data-key]').forEach(button => {
    button.addEventListener('click', () => {
      if (button.dataset.key) press(button.dataset.key);
    });
  });
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || !isActive() || windowElement.hidden || isLauncherOpen() ||
      event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = eventElement(event.target);
    if (target?.closest('textarea,input,[contenteditable]')) return;
    if (event.key === 'Enter' && target?.closest('button,a') && !target.closest('[data-key]')) return;
    const key = keyboardAliases.get(event.key) ?? event.key;
    if (/^[0-9.+*/=-]$/.test(key) || key === 'clear' || key === 'backspace' || key === 'percent') {
      event.preventDefault();
      press(key);
    }
  });
}
