import crypto from 'node:crypto';
import { redactThenCut } from '../../lib/redactCut.js';
import { hasUnsafeChar } from '../../lib/promptData.js';

/**
 * Second look: what a review is, as plain Markdown (store.ts keeps the files in CodeWorks' private reviews folder, not in the
 * project, so no session can rewrite a finding or the diff the reviewer reads).
 *
 * Every value that reaches a file is one line, masked first and cut after (redactThenCut), so a finding can never forge a
 * heading, a field or a secret.
 */

/** The name a second look session is given. Nothing relies on it: a reviewer is known only by its private record (store.ts). */
export const REVIEW_NAME = 'Second look';
export const MAX_FINDINGS = 32;
export const MAX_REVIEW_BYTES = 128 * 1024;
export const MAX_LISTED = 10;
export const SEVERITIES = ['high', 'medium', 'low'] as const;
export const CATEGORIES = ['bug', 'security', 'test', 'design', 'style', 'other'] as const;
export const STATES = ['open', 'sent', 'dismissed'] as const;
export type Severity = (typeof SEVERITIES)[number];
export type Category = (typeof CATEGORIES)[number];
export type FindingState = (typeof STATES)[number];

export interface Finding {
  file: string;
  line: number;
  severity: Severity;
  category: Category;
  summary: string;
  scenario: string;
  state: FindingState;
}

export interface Review {
  id: string;
  status: 'waiting' | 'reported';
  covers: string;
  commit: string;
  /** The session the changes were made in (the one Send to the session reaches). */
  session: string;
  startedAt: number;
  reportedAt: number | null;
  summary: string;
  /** More findings were given than the cap. */
  capped: boolean;
  findings: Finding[];
}

export const REVIEW_ID = /^[0-9a-f]{8}$/;
export const newReviewId = (): string => crypto.randomBytes(4).toString('hex');

/** One masked line of at most `max` characters: control and invisible characters become blanks, whitespace is squeezed. */
export function oneLine(value: unknown, max: number): string {
  const raw = typeof value === 'string' ? value.slice(0, max * 8) : '';
  const flat = Array.from(raw, (ch) => (hasUnsafeChar(ch, '') ? ' ' : ch)).join('').replace(/\s+/g, ' ').trim();
  return redactThenCut(flat, max, { lineCut: 'ellipsis' }).text.replace(/\s+/g, ' ').trim();
}

const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** Validates the findings a reviewer reported. Throws (400) in words written for Claude, naming the finding that is wrong. */
export function cleanFindings(input: unknown): { findings: Finding[]; capped: boolean } {
  if (!Array.isArray(input)) throw fail(400, 'findings must be a list (it may be empty when you found nothing).');
  const capped = input.length > MAX_FINDINGS;
  const findings: Finding[] = [];
  input.slice(0, MAX_FINDINGS).forEach((x, i) => {
    const f = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const at = `Finding ${i + 1}`;
    const file = oneLine(f.file, 300);
    const summary = oneLine(f.summary, 300);
    if (!file) throw fail(400, `${at} needs a file (a path from the project's top).`);
    if (!summary) throw fail(400, `${at} needs a summary.`);
    const line = f.line === undefined || f.line === null ? 0 : f.line;
    if (typeof line !== 'number' || !Number.isInteger(line) || line < 0 || line > 10_000_000) throw fail(400, `${at}: line must be a whole number (0 when it is about the whole file).`);
    if (!(SEVERITIES as readonly unknown[]).includes(f.severity)) throw fail(400, `${at}: severity must be high, medium or low.`);
    const category = (CATEGORIES as readonly unknown[]).includes(f.category) ? (f.category as Category) : 'other';
    findings.push({ file, line, severity: f.severity as Severity, category, summary, scenario: oneLine(f.scenario, 800), state: 'open' });
  });
  // Ranked: the worst first; findings of one severity stay in the order they were given.
  const rank = (s: Severity) => SEVERITIES.indexOf(s);
  findings.sort((a, b) => rank(a.severity) - rank(b.severity));
  return { findings, capped };
}

/** The review as Markdown. */
export function renderReview(r: Review): string {
  const lines = [
    `# Second look ${r.id}`,
    '',
    `- Status: ${r.status}`,
    `- Covers: ${oneLine(r.covers, 200)}`,
    `- Commit: ${/^[0-9a-f]{7,64}$/.test(r.commit) ? r.commit : 'unknown'}`,
    `- Session: ${/^[0-9a-f-]{8,40}$/i.test(r.session) ? r.session : 'unknown'}`,
    `- Started: ${new Date(r.startedAt).toISOString()}`,
    `- Reported: ${r.reportedAt ? new Date(r.reportedAt).toISOString() : 'not yet'}`,
    `- Capped: ${r.capped ? 'yes' : 'no'}`,
    `- Summary: ${oneLine(r.summary, 600)}`,
    '',
    '## Findings',
    '',
  ];
  if (r.status === 'reported' && !r.findings.length) lines.push('Found nothing. That does not mean it is safe.', '');
  r.findings.forEach((f, i) => {
    lines.push(
      `### ${i + 1}. ${f.severity}: ${oneLine(f.summary, 300)}`,
      `- File: ${oneLine(f.file, 300)}`,
      `- Line: ${f.line}`,
      `- Category: ${f.category}`,
      `- Failure scenario: ${oneLine(f.scenario, 800)}`,
      `- State: ${f.state}`,
      '',
    );
  });
  return lines.join('\n');
}

const field = (block: string[], name: string): string | undefined => {
  const p = `- ${name}: `;
  const l = block.find((x) => x.startsWith(p));
  return l === undefined ? undefined : l.slice(p.length);
};

/** Reads a review back. Strict: anything that does not fit gives null (a hand-edited or damaged file shows as unreadable, never half-read). */
export function parseReview(text: string, id: string): Review | null {
  if (text.length > MAX_REVIEW_BYTES) return null;
  const [head, ...rest] = text.split(/^## Findings$/m);
  if (rest.length !== 1) return null;
  const hl = head.split('\n');
  if (hl[0] !== `# Second look ${id}`) return null;
  const status = field(hl, 'Status');
  if (status !== 'waiting' && status !== 'reported') return null;
  const started = Date.parse(field(hl, 'Started') ?? '');
  if (!Number.isFinite(started)) return null;
  const reported = field(hl, 'Reported');
  const reportedAt = reported && reported !== 'not yet' ? Date.parse(reported) : null;
  const findings: Finding[] = [];
  const parts = rest[0].split(/^### /m).slice(1);
  for (const p of parts.slice(0, MAX_FINDINGS)) {
    const b = p.split('\n');
    const m = /^(\d+)\. (high|medium|low): (.*)$/.exec(b[0]);
    if (!m) return null;
    const line = Number(field(b, 'Line'));
    const state = field(b, 'State');
    const category = field(b, 'Category');
    if (!Number.isInteger(line) || !(STATES as readonly unknown[]).includes(state) || !(CATEGORIES as readonly unknown[]).includes(category)) return null;
    findings.push({ file: field(b, 'File') ?? '', line, severity: m[2] as Severity, category: category as Category, summary: m[3], scenario: field(b, 'Failure scenario') ?? '', state: state as FindingState });
  }
  return {
    id, status, covers: field(hl, 'Covers') ?? '', commit: field(hl, 'Commit') ?? 'unknown', session: field(hl, 'Session') ?? 'unknown',
    startedAt: started, reportedAt: reportedAt !== null && Number.isFinite(reportedAt) ? reportedAt : null,
    summary: field(hl, 'Summary') ?? '', capped: field(hl, 'Capped') === 'yes', findings,
  };
}
