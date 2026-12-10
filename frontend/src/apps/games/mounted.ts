// Controller ownership belongs to the desktop element, without expando properties.
export const mountedGames = new WeakMap<HTMLElement, { destroy(): void }>();
