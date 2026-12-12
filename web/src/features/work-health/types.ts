/** What the server sends (server/src/features/work-health/report.ts). Mirrors, not imports. */
export interface TimeRow { week: string; n: number; median: number | null; low: number | null; high: number | null }
export interface TestsRow { week: string; withTests: number; passed: number; noTests: number; share: number | null }
export interface CountRow { week: string; n: number }
export type Trend = 'up' | 'down' | 'flat' | null;
export interface WorkHealthReport {
  project: string;
  now: number;
  weeks: string[];
  minItems: number;
  minTrendWeeks: number;
  timeToDone: { unit: 'min'; rows: TimeRow[]; trend: Trend };
  waiting: { unit: 'min'; rows: TimeRow[]; trend: Trend };
  tests: { rows: TestsRow[]; trend: Trend };
  rework: { restores: CountRow[]; notYet: CountRow[]; reverts: CountRow[] | null; reedits: CountRow[] | null; gitCapped: boolean };
  definitions: Record<'timeToDone' | 'waiting' | 'tests' | 'restores' | 'notYet' | 'reverts' | 'reedits', string>;
  notes: string[];
}
export type Measure = 'done' | 'wait' | 'tests' | 'restores' | 'not-yet' | 'reverts' | 'reedits';
export interface CountedItem { at: number; text: string }
