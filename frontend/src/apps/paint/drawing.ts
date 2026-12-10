import type { ShapeTool } from './tools';

export const CANVAS_WIDTH = 960;
export const CANVAS_HEIGHT = 600;
export const PAPER_COLOR = '#ffffff';

export interface Point {
  x: number;
  y: number;
}

interface PenStyle {
  color: string;
  size: number;
}

interface ShapeStyle extends PenStyle {
  fill: boolean;
  starSize: number;
  dragged: boolean;
}

export function pointOnCanvas(canvas: HTMLCanvasElement, event: MouseEvent): Point {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) * CANVAS_WIDTH / rect.width,
    y: (event.clientY - rect.top) * CANVAS_HEIGHT / rect.height,
  };
}

export function whiteCanvas(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = PAPER_COLOR;
  ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
}

function applyPen(ctx: CanvasRenderingContext2D, { color, size }: PenStyle) {
  ctx.strokeStyle = color;
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineWidth = size;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
}

export function drawDot(ctx: CanvasRenderingContext2D, point: Point, pen: PenStyle) {
  applyPen(ctx, pen);
  ctx.beginPath();
  ctx.arc(point.x, point.y, pen.size / 2, 0, Math.PI * 2);
  ctx.fill();
}

export function drawSegment(ctx: CanvasRenderingContext2D, from: Point, to: Point, pen: PenStyle) {
  applyPen(ctx, pen);
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
}

function traceStar(ctx: CanvasRenderingContext2D, center: Point, radius: number) {
  // Two equilateral triangles inscribed in the same circle.
  for (const rotation of [-Math.PI / 2, Math.PI / 2]) {
    for (let i = 0; i < 3; i++) {
      const angle = rotation + i * Math.PI * 2 / 3;
      const x = center.x + radius * Math.cos(angle);
      const y = center.y + radius * Math.sin(angle);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }
}

export function drawShape(ctx: CanvasRenderingContext2D, tool: ShapeTool, start: Point, end: Point, style: ShapeStyle) {
  applyPen(ctx, style);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  ctx.beginPath();
  switch (tool) {
    case 'star':
      traceStar(ctx, start, style.dragged ? Math.hypot(dx, dy) : style.starSize);
      break;
    case 'line':
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      break;
    case 'rect':
      ctx.rect(Math.min(start.x, end.x), Math.min(start.y, end.y), Math.abs(dx), Math.abs(dy));
      break;
    case 'ellipse':
      ctx.ellipse((start.x + end.x) / 2, (start.y + end.y) / 2, Math.abs(dx) / 2, Math.abs(dy) / 2, 0, 0, Math.PI * 2);
      break;
  }
  if (style.fill && tool !== 'line') ctx.fill();
  ctx.stroke();
}
