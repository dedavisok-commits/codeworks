/** What GET /api/helper-memory answers (server/src/features/helper-memory/service.ts). */
export type Scope = 'project' | 'local' | 'user' | 'user2';
export interface HelperFolder {
  scope: Scope; scopeText: string; name: string; problem?: string;
  files: string[]; count: number; bytes: number; links: number; newest: number | null; truncated: boolean;
  index: null | { lines: number | null; bytes: number; longer: boolean };
  defined: boolean; tracked: number | null; token: string;
}
export interface HelperMemoryReport {
  project: string; folders: HelperFolder[]; roots: Array<{ scope: Scope; scopeText: string; found: boolean }>;
  limits: { lines: number; bytes: number }; holdDays: number; note: string;
}
/** What POST /api/helper-memory/clear answers. */
export interface Cleared { held: string; from: string; restoreAs: string; root: string; warning?: string }
export interface Note { file: string; bytes: number; text: string; hidden?: string }
