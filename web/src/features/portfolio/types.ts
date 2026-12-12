export interface PortfolioRow {
  name: string; path: string; phase: string | null;
  openSteps: number | null; planned: number | null; building: number | null; boardNote: 'none' | 'unreadable' | null;
  lastCommit: number | null; lastActivity: number | null; weekTokens: number; sessions: number; quiet: boolean;
}
export interface Portfolio { rows: PortfolioRow[]; leftOut: number; quietDays: number; at: number; note: string }
export type SortKey = 'name' | 'phase' | 'open' | 'commit' | 'activity' | 'tokens';
