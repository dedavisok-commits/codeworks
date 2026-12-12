/**
 * Security lane: the words of the line the Error inbox shows beside the Security check button. It says plainly when
 * checks aren't running, so a quiet Security list is never taken for a clean project.
 */

/** GET /api/security-lane/status. */
export interface LaneStatus {
  project: string; name: string; git: boolean;
  reviewAt: number | null; reviewCount: number | null; patternAt: number | null; patternHitAt: number | null; open: number; cap: number | null;
}

/** Reads the reply field by field (a reply from an older or newer CodeWorks never throws). */
export function cleanStatus(v: unknown): LaneStatus | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  if (typeof o.project !== 'string') return null;
  return {
    project: o.project, name: typeof o.name === 'string' ? o.name : '', git: o.git === true,
    reviewAt: num(o.reviewAt), reviewCount: num(o.reviewCount), patternAt: num(o.patternAt), patternHitAt: num(o.patternHitAt), open: num(o.open) ?? 0, cap: num(o.cap),
  };
}

/** Lines that say what is and isn't running, in order of importance. `ago` turns a time into words. */
export function statusLines(s: LaneStatus | null, ago: (t: number) => string): string[] {
  if (!s) return [];
  const out: string[] = [];
  if (s.cap !== null && s.open >= s.cap) out.push(`The Security list is full (${s.open} open): more findings are not recorded until some are fixed or ignored.`);
  if (!s.git) out.push("Not a git repository, so branch checks can't run.");
  out.push(s.reviewAt ? `Last security check: ${ago(s.reviewAt)}${s.reviewCount === null ? '' : `, ${s.reviewCount === 1 ? '1 finding' : `${s.reviewCount} findings`}`}.` : 'Last security check: never.');
  out.push(s.patternAt ? `The pattern check last looked at an edit ${ago(s.patternAt)}.` : "The pattern check hasn't looked at an edit in this project yet (it runs in sessions started after the feature was turned on).");
  return out;
}

/** GET /api/security-lane/weekly: the weekly deep pass for a project. */
export interface Weekly {
  available: boolean; git: boolean; on: boolean; paused: boolean; pausedWhy: string | null; nextAt: number | null;
  last: { at: number; status: string; why: string | null } | null;
  preview: { schedule: string; model: string; mode: string; tokenCap: number | null; sends: string; approval: string; next: number[]; warnings: string[] };
}

export function cleanWeekly(v: unknown): Weekly | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const p = (o.preview && typeof o.preview === 'object' ? o.preview : null) as Record<string, unknown> | null;
  if (!p || typeof p.approval !== 'string' || typeof p.sends !== 'string') return null;
  const str = (x: unknown) => (typeof x === 'string' ? x : null);
  const l = (o.last && typeof o.last === 'object' ? o.last : null) as Record<string, unknown> | null;
  return {
    available: o.available === true, git: o.git === true, on: o.on === true, paused: o.paused === true, pausedWhy: str(o.pausedWhy),
    nextAt: typeof o.nextAt === 'number' ? o.nextAt : null,
    last: l && typeof l.at === 'number' && typeof l.status === 'string' ? { at: l.at, status: l.status, why: str(l.why) } : null,
    preview: {
      schedule: str(p.schedule) ?? '', model: str(p.model) ?? '', mode: str(p.mode) ?? '', tokenCap: typeof p.tokenCap === 'number' ? p.tokenCap : null, sends: p.sends, approval: p.approval,
      next: Array.isArray(p.next) ? p.next.filter((x): x is number => typeof x === 'number') : [],
      warnings: Array.isArray(p.warnings) ? p.warnings.filter((x): x is string => typeof x === 'string') : [],
    },
  };
}

/** The button's word: off, on, or paused. */
export const weeklyWord = (w: Pick<Weekly, 'on' | 'paused'>): string => (w.on ? 'on' : w.paused ? 'paused' : 'off');

/** What the person is told about the mode a weekly run uses. */
export function modeLine(mode: string): string {
  if (mode === 'plan') return 'Runs in plan mode: it cannot edit files.';
  if (mode === 'acceptEdits') return 'Runs in accept-edits mode: Claude may edit files without asking.';
  return mode ? `Runs in ${mode} mode.` : '';
}
