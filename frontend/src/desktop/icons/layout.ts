import { clamp } from '../../shared/math';
import { writeStorage } from '../../shared/storage';

const STORAGE_KEY = 'havanagila.desktop-icons.v1';
const MODES = ['wide', 'narrow'] as const;
type LayoutMode = (typeof MODES)[number];

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface DesktopGeometry {
  width: number;
  height: number;
  mode: LayoutMode;
  iconWidth: number;
  iconHeight: number;
  gap: number;
}

export type IconLayouts = Record<LayoutMode, Map<string, Point>>;

export function emptyLayouts(): IconLayouts {
  return { wide: new Map(), narrow: new Map() };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNormalized(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

export function loadLayouts(ids: readonly string[], onError: () => void): IconLayouts {
  const layouts = emptyLayouts();
  try {
    // Unlike readStorage(), this distinguishes a missing key from a blocked read.
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return layouts;
    const saved: unknown = JSON.parse(raw);
    if (!isRecord(saved) || saved.version !== 1 || !isRecord(saved.layouts)) return layouts;
    for (const mode of MODES) {
      const source = saved.layouts[mode];
      if (!isRecord(source)) continue;
      for (const id of ids) {
        if (!Object.prototype.hasOwnProperty.call(source, id)) continue;
        const position = source[id];
        if (isRecord(position) && isNormalized(position.x) && isNormalized(position.y)) {
          layouts[mode].set(id, { x: position.x, y: position.y });
        }
      }
    }
  } catch {
    onError();
  }
  return layouts;
}

export function saveLayouts(layouts: IconLayouts): boolean {
  return writeStorage(STORAGE_KEY, JSON.stringify({
    version: 1,
    layouts: {
      wide: Object.fromEntries(layouts.wide),
      narrow: Object.fromEntries(layouts.narrow),
    },
  }));
}

export function measureDesktop(desktop: HTMLElement): DesktopGeometry {
  const width = desktop.clientWidth;
  const height = desktop.clientHeight;
  const narrow = window.matchMedia('(max-width: 640px)').matches;
  const gap = narrow ? (width <= 360 ? 6 : 7) : 9;
  return {
    width,
    height,
    mode: narrow ? 'narrow' : 'wide',
    iconWidth: Math.min(width, narrow ? Math.max(1, (width - 28 - gap * 2) / 3) : 98),
    iconHeight: Math.min(height, narrow && width <= 360 ? 91 : 100),
    gap,
  };
}

function layoutBounds({ width, height, iconWidth, iconHeight }: DesktopGeometry): Point {
  return { x: Math.max(0, width - iconWidth), y: Math.max(0, height - iconHeight) };
}

export function layoutPosition(g: DesktopGeometry, index: number, preferred?: Point): Point {
  const limits = layoutBounds(g);
  let x: number;
  let y: number;
  if (preferred) {
    x = preferred.x * limits.x;
    y = preferred.y * limits.y;
  } else if (g.mode === 'narrow') {
    x = 14 + (index % 3) * (g.iconWidth + g.gap);
    y = (g.width <= 360 ? 14 : 20) + Math.floor(index / 3) * (g.iconHeight + 12);
  } else {
    const rows = Math.max(1, Math.floor((g.height - 26 - 40 + 9) / 109));
    x = 24 + Math.floor(index / rows) * 107;
    y = 26 + (index % rows) * 109;
  }
  return { x: clamp(x, 0, limits.x), y: clamp(y, 0, limits.y) };
}

export function normalizePosition(g: DesktopGeometry, position: Point, previous?: Point): Point {
  const limits = layoutBounds(g);
  return {
    x: limits.x ? clamp(position.x / limits.x, 0, 1) : (previous?.x ?? 0),
    y: limits.y ? clamp(position.y / limits.y, 0, 1) : (previous?.y ?? 0),
  };
}
