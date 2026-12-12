import { today } from '../../win/parts/planText';

/** Course kit on the web side: the server's shapes (server/src/features/course-kit/routes.ts, handin.ts) and the words for them. */

export interface CourseListing { commit: string; course: { name: string; version: string; assignments: string[] } | null; assignments: Array<{ id: string; title?: string; due?: string | null; points?: number | null; problem?: string }>; problems: string[]; warnings: string[] }
export interface AssignmentView {
  id: string; title: string; due: string | null; points: number | null; level: string | null; permissionMode: string; digest: string;
  starterFiles: number; testFiles: number; hasBoard: boolean; hasRequirements: boolean;
  claudeMd: string | null; done: string | null; doneTest: string | null;
  skills: Array<{ path: string; text: string | null }>; left: string[]; unused: string[];
}
export interface AssignmentPreview { commit: string; course: CourseListing['course']; assignment?: AssignmentView; prepared?: string; problems: string[]; warnings: string[] }
/** What the New project row sends (POST /api/projects/new body.parts['course-kit']). */
export interface CoursePick { prepared: string; digest: string; skills?: boolean }

export interface AssignmentRecord { source: string; commit: string; courseName: string; courseVersion: string; id: string; assignment: { title: string; due: string | null; points: number | null; level: string | null; permissionMode: string; kind?: 'standard' | 'skill-lab' }; skills: boolean; at: number }
export interface HandInFile { name: string; bytes: number; at: number }
export interface ProjectCourse { course: AssignmentRecord | null; words?: string; handIns?: HandInFile[] }
export interface HandInPreview {
  assignment: { id: string; title: string; course: string; due: string | null; points: number | null };
  files: Array<{ path: string; bytes: number }>; moreFiles: number; uncommitted: string[]; blocked: Array<{ path: string; why: string }>;
  head: string | null; test: { command: string | null; why: string | null }; words: string;
}
export interface HandInResult { file: HandInFile; state: 'passed' | 'failed' | 'incomplete' | 'not run'; words: string; checks: Array<{ id: string; label: string; state: string; command?: string; detail: string }>; handIns: HandInFile[] }
export interface UpdateView { newer: boolean; commit: string; courseVersion: string; baseVersion: string; files: Array<{ path: string; change: 'changed' | 'added' | 'removed'; theirs: string | null; base: string | null; yours: string | null }>; note: string }

export const STATE_WORDS: Record<HandInResult['state'], string> = { passed: 'The tests passed', failed: 'The tests failed', incomplete: 'The tests did not finish', 'not run': 'No test command was run (a skill lab is handed in with your own check of the skill)' };
export const PERMISSION_WORDS: Record<string, string> = { default: 'Claude asks before it edits', acceptEdits: 'Claude may edit files without asking', plan: 'Claude plans first and changes nothing until you agree' };
/** The day in the viewer's own time zone (YYYY-MM-DD), never the UTC day: an evening hand-in keeps its own date. */
export const dayOf = (ms: number) => today(new Date(ms));
export const kb = (n: number) => (n < 1024 ? `${n} bytes` : n < 1024 * 1024 ? `${Math.ceil(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** One line saying what Get puts in the new project. */
export function addsLine(a: AssignmentView, skills: boolean): string {
  const bits = [`${a.starterFiles} starter file${a.starterFiles === 1 ? '' : 's'}`];
  if (a.testFiles) bits.push(`${a.testFiles} test file${a.testFiles === 1 ? '' : 's'}`);
  if (a.claudeMd !== null) bits.push('its CLAUDE.md');
  if (a.hasBoard || a.hasRequirements) bits.push('the Plan');
  if (a.done !== null) bits.push('a done.md to approve');
  if (skills && a.skills.length) bits.push(`${a.skills.length} skill file${a.skills.length === 1 ? '' : 's'}`);
  return `Adds ${bits.join(', ')}.`;
}

/* Course skills with evals: the author's Score card. */
export interface ScoreCost { parsed: boolean; alwaysOn: number | null; qualifier: '~' | '<'; line: string; why?: string; claudeVersion: string | null }
export interface ScoreEstimate {
  commit: string; assignment: string; title: string; skillFiles: number; cases: number;
  plan: { cases: number; runs: number; agentRuns: number; judgeCalls: number };
  cost: ScoreCost; rough: number; fat: boolean; maxCostUsd: number; held: string | null; previous: { commit: string; score: number | null } | null;
}
export interface ScoreOutcome { ok: boolean; why?: string; summary?: { overallScore: number | null; meanDelta: number | null; casesPassed: number | null; casesTotal: number | null; partial: boolean; claudeVersion: string | null; costUsd: number | null; cases: Array<{ name: string; score: number | null; delta: number | null }> } }
export interface ScoreStatus {
  held?: string | null;
  running: { startedAt: number; plan: { agentRuns: number } } | null;
  last: { at: number; commit: string; outcome: ScoreOutcome } | null;
  freezes: Array<{ at: number; commit: string; score: number | null; overridden: boolean }>;
}
export const pct = (n: number | null) => (n === null ? 'no figure' : `${Math.round(n * 100)}%`);
export const FAT_WORDS = 'These skills add a lot to every turn of every student session. Shorten their descriptions.';

/* Skill lab. */
export interface LabCase { name: string; score: number | null; delta: number | null }
export interface LabReportView { at: number; mode: 'quick' | 'full'; runs: number; outcome: { ok: boolean; why?: string; summary?: { overallScore: number | null; meanDelta: number | null; partial: boolean; claudeVersion: string | null; cases: LabCase[] } } }
export interface LabStatus {
  assignment: string; held: string | null; skills: string[]; cases: number; problems: string[];
  running: { startedAt: number; mode: 'quick' | 'full'; plan: { agentRuns: number } } | null; reports: LabReportView[];
}
export interface LabEstimate { mode: 'quick' | 'full'; skills: string[]; cases: number; plan: { runs: number; ablation: string; agentRuns: number }; cost: ScoreCost; rough: number; fat: boolean; maxCostUsd: number; held: string | null; problems: string[] }
export const LAB_MODE_WORDS = {
  quick: 'Quick: your skill alone, one run of each case. Cheap, to iterate. It does not show the skill beats no skill.',
  full: 'Full: each case three times with your skill and three times without it, and the difference. This is the check to hand in.',
} as const;
export const RUNS_VARY = 'Runs are not the same every time: a score can move on a rerun, so never trust one.';

export interface PacketView {
  id: string; label: string; at: number; bytes: number; course: string | null; assignment: string | null; title: string | null;
  skills: string[]; problems: string[]; studentReport: { mode: string; overallScore: number | null; meanDelta: number | null; note: string } | null;
  marks: Array<{ at: number; course?: string; assignment?: string; differs?: boolean; outcome: { ok: boolean; why?: string; summary?: { overallScore: number | null; meanDelta: number | null; partial: boolean; cases: LabCase[] } } }>;
}
/** A saved set of held-back cases: what the teacher marks against. */
export interface HeldSet { course: string; assignment: string; cases: number }
/** Does the teacher's pick differ from what the packet claims? (The server decides; this only words the card.) */
export const pickDiffers = (p: { course: string | null; assignment: string | null }, pick: { course: string; assignment: string }): boolean =>
  !!pick.course.trim() && !!pick.assignment.trim() && (pick.course.trim() !== p.course || pick.assignment.trim() !== p.assignment);
/** The pass band: the share of the teacher's cases a skill must beat the no-skill run on (mirrors MARK.passBand on the server, for the words only). */
export function bandWords(cases: LabCase[], share = 0.75): string {
  const beat = cases.filter((c) => (c.delta ?? 0) > 0).length;
  const need = Math.ceil(share * cases.length);
  return `Beat the no-skill run on ${beat} of ${cases.length} cases (${beat >= need ? 'in' : 'under'} the pass band of ${need}).`;
}
