export function requireElement<T extends Element = HTMLElement>(scope: ParentNode, selector: string): T {
  const element = scope.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
}

export function eventElement(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : null;
}
