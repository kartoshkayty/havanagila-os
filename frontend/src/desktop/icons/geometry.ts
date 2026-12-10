import { clamp } from '../../shared/math';
import type { DesktopGeometry, Point } from './layout';

interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function desktopPoint(desktop: HTMLElement, event: MouseEvent): Point {
  const bounds = desktop.getBoundingClientRect();
  return {
    x: event.clientX - bounds.left - desktop.clientLeft,
    y: event.clientY - bounds.top - desktop.clientTop,
  };
}

export function dragOffset(positions: Iterable<Point>, g: DesktopGeometry, dx: number, dy: number): Point {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const position of positions) {
    left = Math.min(left, position.x);
    top = Math.min(top, position.y);
    right = Math.max(right, position.x + g.iconWidth);
    bottom = Math.max(bottom, position.y + g.iconHeight);
  }
  return { x: clamp(dx, -left, g.width - right), y: clamp(dy, -top, g.height - bottom) };
}

export function selectionBounds(start: Point, end: Point, g: DesktopGeometry): Bounds {
  const x1 = clamp(start.x, 0, g.width);
  const y1 = clamp(start.y, 0, g.height);
  const x2 = clamp(end.x, 0, g.width);
  const y2 = clamp(end.y, 0, g.height);
  return {
    left: Math.min(x1, x2),
    top: Math.min(y1, y2),
    right: Math.max(x1, x2),
    bottom: Math.max(y1, y2),
  };
}

export function intersectsIcon(bounds: Bounds, point: Point, g: DesktopGeometry): boolean {
  return point.x < bounds.right && point.x + g.iconWidth > bounds.left
    && point.y < bounds.bottom && point.y + g.iconHeight > bounds.top;
}
