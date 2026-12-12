import { newWin, type Col, type Layout, type ViewKind } from '../../win/workbook';

/**
 * The windows a projector may show: an allow-list, so a window nobody thought about is never drawn. The
 * Terminal is left out on purpose: it shows exactly what Claude Code prints, which can hold the signed-in email.
 */
export const PRESENT_KINDS: ReadonlySet<ViewKind> = new Set<ViewKind>(['conversation', 'changes', 'preview']);

const column = (size: number, view: ViewKind): Col => {
  const w = { ...newWin(view), size: 100 };
  return { id: `pc-${w.id}`, size, windows: [w] };
};

/** The Projector layout: Conversation, Changes and Preview side by side, nothing else. */
export function projectorLayout(): Layout {
  return { cols: [column(40, 'conversation'), column(30, 'changes'), column(30, 'preview')] };
}
