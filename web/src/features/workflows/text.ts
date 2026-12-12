/**
 * What GET /api/workflows answers (server/src/features/workflows/service.ts WorkflowsAnswer) and the words for it. The answer
 * is checked before it is drawn: a shape that isn't this draws nothing.
 */
export interface Run { id: string; name: string; status: string; description: string; since: number | null }
export interface Saved { file: string; name: string; description: string }
export interface WorkflowsAnswer {
  session: string;
  readable: boolean;
  why?: string;
  asOf: number | null;
  runs: Run[];
  goal: { condition: string; setAt: number | null } | null;
  goalNote: string | null;
  compat: 'tested' | 'newer' | 'older' | 'unknown';
  saved: { project: Saved[]; personal: Saved[]; note: string | null };
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const isSaved = (v: unknown): v is Saved => !!v && typeof v === 'object' && isStr((v as Saved).file) && isStr((v as Saved).name) && isStr((v as Saved).description);

export function isAnswer(v: unknown): v is WorkflowsAnswer {
  const a = v as Partial<WorkflowsAnswer> | null;
  return !!a && typeof a === 'object' && isStr(a.session) && typeof a.readable === 'boolean' && Array.isArray(a.runs)
    && a.runs.every((r) => !!r && isStr(r.id) && isStr(r.name) && isStr(r.status) && isStr(r.description))
    && !!a.saved && Array.isArray(a.saved.project) && Array.isArray(a.saved.personal) && a.saved.project.every(isSaved) && a.saved.personal.every(isSaved)
    && (a.goal === null || (!!a.goal && isStr(a.goal.condition)));
}

/** Is there anything worth a section: a run, a goal or a saved workflow. Otherwise the section stays out of the way. */
export function hasContent(a: WorkflowsAnswer | null): boolean {
  return !!a && a.readable && (a.runs.length > 0 || !!a.goal || a.saved.project.length > 0 || a.saved.personal.length > 0);
}

/** A run's one line: its name, or "(unnamed workflow)" when Claude Code gave none. */
export const runTitle = (r: Run): string => r.name || '(unnamed workflow)';

/** What the log's goal line can and can't say, in plain words. */
export const GOAL_LIMIT = "CodeWorks can't see the checker's verdict, so this goal may already be met. Turns checked, tokens and the reason are not shown: Claude Code does not document where they are kept.";
export const RUN_LIMIT = "Phases, each agent's status and tokens are not shown: Claude Code does not document where they are kept. The list is as of the last turn end.";
export const NEWER_NOTE = "This Claude Code is newer than the one CodeWorks was tested with, so the goal read from its log may be missing or wrong.";
