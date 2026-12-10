export const tools = [
  {
    id: 'brush', label: 'Кисть', shortcut: 'B',
    paths: '<path d="m15 4 5 5-9 9-5-5Z"/><path d="M6 13c-5 1-1 5-4 7 5 1 8-1 7-4"/>',
    hint: 'Кисть · ведите по холсту. Esc — отменить текущий штрих.',
  },
  {
    id: 'eraser', label: 'Ластик', shortcut: 'E',
    paths: '<path d="m14 3 7 7-11 11H5l-4-4Z"/><path d="m7 11 7 7M10 21h11"/>',
    hint: 'Ластик · рисует белым по белому холсту.',
  },
  {
    id: 'line', label: 'Линия', shortcut: 'L', paths: '<path d="m4 20 16-16"/>',
    hint: 'Линия · нажмите и тяните до конечной точки.',
  },
  {
    id: 'rect', label: 'Прямоугольник', shortcut: 'R', paths: '<rect x="3" y="5" width="18" height="14" rx="1"/>',
    hint: 'Прямоугольник · тяните от одного угла к другому.',
  },
  {
    id: 'ellipse', label: 'Эллипс', shortcut: 'O', paths: '<ellipse cx="12" cy="12" rx="9" ry="7"/>',
    hint: 'Эллипс · нажмите и тяните, чтобы задать размер.',
  },
  {
    id: 'star', label: 'Звезда Давида', shortcut: 'S', paths: '<path d="M12 2 3.34 17h17.32ZM12 22 3.34 7h17.32Z"/>',
    hint: 'Звезда Давида · нажмите для штампа; тяните от центра, чтобы изменить радиус.',
  },
] as const;

export type PaintTool = (typeof tools)[number];
export type ToolId = PaintTool['id'];
type FreehandTool = 'brush' | 'eraser';
export type ShapeTool = Exclude<ToolId, FreehandTool>;

export function isFreehand(tool: ToolId): tool is FreehandTool {
  return tool === 'brush' || tool === 'eraser';
}

export function supportsFill(tool: ToolId): boolean {
  return tool === 'rect' || tool === 'ellipse' || tool === 'star';
}
