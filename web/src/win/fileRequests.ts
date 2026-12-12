import { create } from 'zustand';

/** "Open this file" requests (terminal file links, /cw commands): the session's Files window picks them up. */
export interface FileRequest { cwd: string; path: string; line?: number; seq: number }
export const useFileRequest = create<{ req: FileRequest | null; handled: number; open(r: Omit<FileRequest, 'seq'>): void; done(seq: number): void }>((set, get) => ({
  req: null,
  handled: 0, // the last request a Files window opened: each request is opened once, not again on every remount
  open: (r) => set({ req: { ...r, seq: Date.now() } }),
  done: (seq) => { if (seq > get().handled) set({ handled: seq }); },
}));
