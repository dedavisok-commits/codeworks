/** The Done gate's answers (server/src/features/done-gate/: gate.ts StatusView, store.ts Report). Mirrors, not imports. */
export interface DoneSpec { test: string | null; lint: string | null; style: boolean; requirements: boolean; writable: boolean; tries: number; minutes: number }
export type CheckState = 'passed' | 'failed' | 'skipped' | 'incomplete';
export interface CheckResult {
  id: 'test' | 'lint' | 'style' | 'requirements';
  label: string;
  /** 'claude': the row is Claude's own mark (the Requirements' status), not something CodeWorks ran. */
  by: 'codeworks' | 'claude';
  state: CheckState;
  command?: string;
  exitCode?: number | null;
  sandboxed?: boolean;
  timedOut?: boolean;
  durationMs?: number;
  detail: string;
}
export interface Report {
  id: string;
  at: number;
  endedAt: number | null;
  source: 'gate' | 'manual';
  sessionId: string | null;
  state: 'running' | 'passed' | 'failed' | 'incomplete';
  checks: CheckResult[];
  warnings: string[];
  outcome?: 'blocked' | 'handed-back' | 'passed' | 'not-finished' | 'accepted';
  attempt?: number;
  tries?: number;
}
export interface HandBack { kind?: 'failing' | 'needs-approval' | 'did-not-finish'; at: number; sessionId: string | null; tries: number; failing: string[]; reportId: string }
export interface DoneStatus {
  project: string;
  enabled: boolean;
  approved: { spec: DoneSpec; at: number; testFiles: number | null; deps: Record<string, string> } | null;
  file: { path: string; exists: boolean; text: string | null; tooBig: boolean; hash: string | null; read: { spec: DoneSpec; warnings: string[]; empty: boolean } };
  differs: boolean;
  /** The files an approval covers besides the command text, and which of them changed since the approval. */
  deps: { files: string[]; changed: string[]; hash: string; capped: boolean };
  /** bubblewrap is installed on this server: without it nothing is approved or run. */
  sandbox: boolean;
  running: { id: string; startedAt: number } | null;
  reports: Report[];
  handBack: HandBack | null;
  log: Array<{ at: number; what: 'approved' | 'accepted' | 'turned-off'; note: string }>;
  testFiles: { now: number | null; atApproval: number | null };
  warnings: string[];
}
