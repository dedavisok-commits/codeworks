/** What GET /api/remember-this answers (server/src/features/remember-this/routes.ts). */
export interface Quote { text: string; at: number; session: string; notYet: boolean }
export interface Suggestion { line: string; count: number; sessions: number; notYet: number; quotes: Quote[]; tokens: string[] }
export interface SaidReport {
  project: string; suggestions: Suggestion[]; moreHidden: number; dismissedHidden: number; coveredHidden: number; min: number;
  scanned: { sessions: number; messages: number }; claudeMdLines: number | null; claudeMdState: string; note: string;
}
