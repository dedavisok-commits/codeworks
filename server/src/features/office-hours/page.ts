import { redactThenCut } from '../../lib/redactCut.js';
import { stripQueries } from '../work-journal/record.js';

/**
 * The office-hours packet's page: plain Markdown from what CodeWorks saw in one session, for the student to carry to
 * office hours, an email or a forum post themselves. Pure: the pieces come in already gathered (gather.ts); every text is
 * masked whole (lib/redactCut.ts redactThenCut, web addresses' queries stripped first) and only then cut, and the whole
 * page has a length cap. Nothing is stored and nothing is sent.
 */

export const PARTS = ['words', 'prompts', 'errors', 'tried', 'files', 'commits', 'git'] as const;
export type Part = (typeof PARTS)[number];
export const PART_TITLES: Readonly<Record<Part, string>> = {
  words: 'What I am stuck on',
  prompts: 'My last prompts',
  errors: 'Errors still open',
  tried: 'What was tried (commands CodeWorks saw)',
  files: 'Files changed',
  commits: 'Commits',
  git: 'Where the project is',
};

/** The most of the student's own words, of one prompt, of one error and of the whole page. */
export const WORDS_MAX = 2000;
export const PROMPT_MAX = 600;
export const LINE_MAX = 300;
export const PAGE_MAX = 20_000;

export interface Pieces {
  project: string;
  prompts: Array<{ at: number; text: string }>;
  errors: Array<{ kind: string; message: string; count: number; at: number }>;
  tried: string[];
  files: Array<{ path: string; edits: number }>;
  commits: Array<{ hash: string; message: string }>;
  git: { branch: string | null; changed: number | null } | null;
  /** From when, to when the pieces cover. */
  since: number;
  until: number;
}

const masked = (text: string, max: number) => redactThenCut(text, max, { pre: stripQueries, lineCut: 'ellipsis' }).text;
const one = (text: string, max = LINE_MAX) => masked(text, max * 2).replace(/\s+/g, ' ').trim().slice(0, max);
const quote = (text: string) => text.split('\n').map((l) => `> ${l.replace(/</g, '&lt;')}`).join('\n');
const md = (text: string) => text.replace(/</g, '&lt;');

function when(ts: number, tz?: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ts));
}

/** How many items each part holds (the dialog's tick list). */
export function partCounts(p: Pieces, words: string): Record<Part, number> {
  return {
    words: words.trim() ? 1 : 0, prompts: p.prompts.length, errors: p.errors.length, tried: p.tried.length, files: p.files.length, commits: p.commits.length,
    git: p.git && (p.git.branch || p.git.changed !== null) ? 1 : 0,
  };
}

/** The page, with only the parts chosen. `cut`: the page was longer than PAGE_MAX and its end was left out. */
export function buildPage(p: Pieces, words: string, parts: ReadonlyArray<Part>, tz?: string): { text: string; cut: boolean } {
  const on = new Set(parts);
  const out: string[] = [
    `# I'm stuck: ${md(one(p.project, 120))}`, '',
    `Made by CodeWorks from what it saw in one session, ${when(p.since, tz)} to ${when(p.until, tz)}. Anything that looked like a key or password was hidden. It lists only what happened in CodeWorks: commands typed in another terminal aren't in it.`, '',
  ];
  const section = (part: Part, lines: string[]) => { if (on.has(part) && lines.length) out.push(`## ${PART_TITLES[part]}`, '', ...lines, ''); };
  section('words', words.trim() ? [quote(masked(words, WORDS_MAX))] : []);
  section('prompts', p.prompts.flatMap((x) => [`- ${when(x.at, tz)}:`, quote(masked(x.text, PROMPT_MAX)).replace(/^/gm, '  ')]));
  section('errors', p.errors.map((e) => `- ${e.kind === 'test' ? 'Tests' : e.kind === 'build' ? 'Build' : 'Claude'} failed${e.count > 1 ? ` ${e.count} times` : ''}, last at ${when(e.at, tz)}: ${md(one(e.message))}`));
  section('tried', p.tried.map((t) => `- ${md(one(t))}`));
  section('files', p.files.map((f) => `- ${md(one(f.path, 200))}${f.edits > 1 ? ` (${f.edits} edits)` : ''}`));
  section('commits', p.commits.map((c) => `- ${c.hash.slice(0, 10)} ${md(one(c.message, 200))}`));
  if (p.git) {
    section('git', [
      ...(p.git.branch ? [`- Branch: ${md(one(p.git.branch, 120))}`] : []),
      ...(p.git.changed !== null ? [`- Files changed and not committed: ${p.git.changed}`] : []),
    ]);
  }
  const text = out.join('\n').trimEnd() + '\n';
  if (text.length <= PAGE_MAX) return { text, cut: false };
  const kept = text.slice(0, PAGE_MAX);
  return { text: `${kept.slice(0, kept.lastIndexOf('\n'))}\n\n[… the rest was left out: the page is capped at ${PAGE_MAX.toLocaleString('en-US')} characters]\n`, cut: true };
}
