const symbols = { '+': '+', '-': '−', '*': '×', '/': '÷' } as const;
const ready = 'Готов к вычислениям';
const error = 'Ошибка';
const divisionByZero = 'На ноль делить нельзя';

type Operation = keyof typeof symbols;

interface Calculation {
  stored: number;
  operation: Operation;
}

export interface CalculatorState {
  value: string;
  expression: string;
  operation: Operation | null;
}

function isOperation(key: string): key is Operation {
  return Object.hasOwn(symbols, key);
}

function pretty(number: string | number): string {
  return String(number).replace('.', ',');
}

function format(number: number): string {
  return Number.isFinite(number) ? String(Number(number.toPrecision(12))) : error;
}

function calculate({ stored: a, operation }: Calculation, b: number): number {
  switch (operation) {
    case '+': return a + b;
    case '-': return a - b;
    case '*': return a * b;
    case '/': return b === 0 ? Number.NaN : a / b;
  }
}

// A small explicit state machine; it never evaluates expressions as code.
export function createCalculator() {
  let value = '0';
  let pending: Calculation | null = null;
  let fresh = true;
  let expression = ready;

  function clear(): void {
    value = '0';
    pending = null;
    fresh = true;
    expression = ready;
  }

  function input(key: string): CalculatorState {
    if (key === 'clear') {
      clear();
    } else if (/^[0-9.]$/.test(key)) {
      if (value === error) clear();
      if (fresh) {
        value = key === '.' ? '0.' : key;
        fresh = false;
        if (!pending) expression = '';
      } else if (key === '.') {
        if (!value.includes('.') && !value.includes('e')) value += '.';
      } else if (value.replace(/[^0-9]/g, '').length < 12) {
        value = value === '0' ? key : value + key;
      }
    } else if (value !== error) {
      if (key === 'sign') {
        if (Number(value) !== 0) value = value.startsWith('-') ? value.slice(1) : `-${value}`;
      } else if (key === 'percent') {
        value = format(Number(value) / 100);
      } else if (key === 'backspace' && !fresh) {
        value = value.slice(0, -1);
        if (!value || value === '-') value = '0';
      } else if (isOperation(key)) {
        if (pending && !fresh) value = format(calculate(pending, Number(value)));
        if (value === error) {
          expression = divisionByZero;
          pending = null;
        } else {
          pending = { stored: Number(value), operation: key };
          expression = `${pretty(value)} ${symbols[key]}`;
        }
        fresh = true;
      } else if (key === '=' && pending) {
        expression = `${pretty(pending.stored)} ${symbols[pending.operation]} ${pretty(value)} =`;
        value = format(calculate(pending, Number(value)));
        if (value === error) expression = divisionByZero;
        pending = null;
        fresh = true;
      }
    }
    return { value: pretty(value), expression, operation: pending?.operation ?? null };
  }

  return { input };
}
