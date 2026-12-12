export interface Share { name: string; tokens: number; share: number }
export interface LedgerReport {
  days: number; sinceDay: string; firstDay: string | null; sessions: number;
  /** Every day before this one was removed by the keep setting (null or missing: none removed). */
  removedBefore?: string | null;
  newTokens: number; input: number; output: number; cacheCreation: number; cacheRead: number; cacheHit: number | null;
  byProject: Share[];
  bySession: Array<Share & { sessionId: string; project: string }>;
  byModel: Share[];
  skills: Array<{ name: string; plugin: string; count: number }>;
  /** Exports turned away for want of a good key since CodeWorks started (programs a session runs also send, keyless). */
  refused?: number;
  edits: { accept: number; reject: number; byTool: Array<{ name: string; accept: number; reject: number }> };
}
