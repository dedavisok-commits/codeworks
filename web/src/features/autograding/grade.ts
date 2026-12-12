/** Autograding on the web side: the server's shapes (server/src/features/autograding/grader.ts, store.ts) and the words for them. */

export interface GradeTest { title: string; kind: string; command: string; timeout: number; points: number; expect?: string; match?: string }
export interface GradeFile { path: string; exists: boolean; tooBig: boolean; hash: string | null; problem: string | null; tests: GradeTest[]; outOf: number; warnings: string[] }
export interface TestResult { title: string; points: number; earned: number; state: 'passed' | 'failed' | 'not-run'; reason: string; detail: string; durationMs: number }
export interface GradeRun {
  id: string; at: number; endedAt: number | null; source: 'manual' | 'timer'; state: 'running' | 'complete' | 'incomplete'; score: number; outOf: number;
  tests: TestResult[]; commit: string | null; dirty: boolean; gradingHash: string; testsHash: string; sandboxed: boolean; snapshotHash?: string; snapshotFiles?: number; warnings: string[]; resultHash: string;
}
export interface GradeStatus {
  project: string; sandbox: boolean; file: GradeFile;
  approved: { at: number; hash: string; outOf: number; tests: number } | null;
  differs: boolean;
  deps: { files: string[]; changed: string[]; hash: string; hashes?: Record<string, string>; explicit?: boolean; problems?: string[] };
  timerBlocked?: { at: number; changes: string[] } | null;
  running: { id: string; startedAt: number } | null;
  runs: GradeRun[];
  timer: { on: boolean; minutes: number; min: number; max: number };
  name: string; words: string;
  assignment: { course: string; id: string; title: string; points: number | null } | null;
  warnings: string[];
}
export interface FileText { path: string; text: string | null; bytes: number; note: string }
export interface CopyCheck { copy: 'matches' | 'changed' | 'missing' | 'older'; note: string }

/** An answer shaped like a status (a server that answers something else is not drawn as one). */
export const isGradeStatus = (s: unknown): s is GradeStatus => {
  const d = s as Partial<GradeStatus> | null;
  return !!d && typeof d === 'object' && typeof d.project === 'string' && Array.isArray(d.runs) && Array.isArray(d.warnings) && !!d.file && typeof d.file === 'object' && Array.isArray(d.file.tests)
    && !!d.deps && Array.isArray(d.deps.files) && Array.isArray(d.deps.changed) && typeof d.deps.hash === 'string' && !!d.timer && typeof d.sandbox === 'boolean';
};

export const RUN_WORD: Record<GradeRun['state'], string> = { running: 'Running', complete: 'Finished', incomplete: 'Did not finish' };
export const TEST_WORD: Record<TestResult['state'], string> = { passed: 'Passed', failed: 'Failed', 'not-run': 'Did not run' };
/** "YYYY-MM-DD HH:MM" in the viewer's own time zone (the browser's). */
export const dayOf = (ms: number) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** The line at the top of a finished run. */
export function scoreLine(r: GradeRun): string {
  if (r.state === 'running') return 'Running the tests...';
  if (r.state === 'incomplete') return 'This run did not finish, so there is no score.';
  const passed = r.tests.filter((t) => t.state === 'passed').length;
  return `${r.score} of ${r.outOf} points. ${passed} of ${r.tests.length} tests pass.`;
}
