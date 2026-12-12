/** What GET /api/rule-budget answers (server/src/features/rule-budget/budget.ts, BudgetReport). */
export interface BudgetFile {
  label: string; kind: string; load: 'always' | 'on demand'; lines: number; bytes: number; tokens: number; note?: string; editor?: 'claude-md';
}
export type FindingKind = 'duplicate' | 'missing-path' | 'missing-script' | 'past-cut';
export interface Finding {
  kind: FindingKind; file: string; line: number; text: string; why: string;
  also?: Array<{ file: string; line: number }>;
  open?: { where: 'claude-md'; line: number } | { where: 'memory'; file: string };
}
export interface BudgetReport {
  project: string; memoryDir: string; files: BudgetFile[];
  total: { files: number; lines: number; bytes: number; tokens: number };
  onDemand: { files: number; bytes: number; tokens: number };
  memoryIndex: null | { lines: number; bytes: number; loadedLines: number; loadedBytes: number; cut: boolean; pastCut: number };
  findings: Finding[];
  limits: { memoryIndexLines: number; memoryIndexBytes: number; importHops: number };
  formula: string; notes: string[]; partial: boolean;
}
