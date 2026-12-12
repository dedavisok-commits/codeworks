export type PrStatus = 'waiting' | 'ok' | 'no-pr' | 'no-gh' | 'not-signed-in' | 'no-remote' | 'no-sandbox' | 'detached' | 'no-git' | 'error';

export interface PrState {
  project: string;
  name: string;
  status: PrStatus;
  branch: string | null;
  repo: string | null;
  defaultBranch?: string | null;
  pr: { number: number; title: string; url: string; state: 'OPEN' | 'CLOSED' | 'MERGED'; isDraft: boolean; reviewDecision: string } | null;
  counts: { passing: number; failing: number; pending: number };
  failing: Array<{ name: string; workflow: string; link: string }>;
  line: string;
  at: number;
}

/** A state shaped like one: anything else (an older server, a partial answer) is not drawn as one. */
export const isState = (s: unknown): s is PrState => {
  const d = s as Partial<PrState> | null;
  return !!d && typeof d === 'object' && typeof d.project === 'string' && typeof d.status === 'string' && typeof d.line === 'string' && !!d.counts && typeof d.counts === 'object' && Array.isArray(d.failing);
};

/** The chip's short text: "#12 ✓", "#12 ✗", "#12 …". */
export function chipText(s: PrState): string {
  if (s.status !== 'ok' || !s.pr) return '';
  const n = `#${s.pr.number}`;
  if (s.pr.state === 'MERGED') return `${n} merged`;
  if (s.pr.state === 'CLOSED') return `${n} closed`;
  return `${n} ${s.counts.failing ? '✗' : s.counts.pending ? '…' : s.counts.passing ? '✓' : ''}`.trim();
}
