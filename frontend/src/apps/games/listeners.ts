type GameEventTarget = Window | Document | HTMLElement | MediaQueryList;

type GameEventMap<T extends GameEventTarget> = T extends Window ? WindowEventMap :
  T extends Document ? DocumentEventMap :
  T extends HTMLElement ? HTMLElementEventMap : MediaQueryListEventMap;

export function createListeners() {
  const cleanup: Array<() => void> = [];

  function listen<T extends GameEventTarget, K extends keyof GameEventMap<T> & string>(
    target: T,
    type: K,
    handler: (event: GameEventMap<T>[K]) => void,
    capture?: boolean,
  ): void {
    // The target-specific event map checks the pair before using EventTarget's common overload.
    const listener = handler as EventListener;
    target.addEventListener(type, listener, capture);
    cleanup.push(() => target.removeEventListener(type, listener, capture));
  }

  function dispose(): void {
    for (const remove of cleanup.splice(0)) remove();
  }

  return { listen, dispose };
}
