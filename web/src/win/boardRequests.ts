import { create } from 'zustand';

/**
 * "Open this board" requests (the Browser window's "To Design board", /cw-board): the worksheet's Design board window
 * picks them up once, like file links. `capture` (a page captured in the Browser window) is drawn into the board.
 */
export interface BoardRequest { project: string; name: string; capture?: unknown; seq: number }
export const useBoardRequest = create<{ req: BoardRequest | null; handled: number; open(r: Omit<BoardRequest, 'seq'>): void; done(seq: number): void }>((set, get) => ({
  req: null,
  handled: 0,
  open: (r) => set({ req: { ...r, seq: Date.now() } }),
  done: (seq) => { if (seq > get().handled) set({ handled: seq }); },
}));
