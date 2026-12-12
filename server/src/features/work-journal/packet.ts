import path from 'node:path';
import { dayOf } from '../../lib/ideasFile.js';
import { JOURNAL_KINDS, KIND_LABELS, type JournalKind } from './record.js';
import type { ChainCheck, Entry, Stats } from './store.js';

/**
 * The hand-in packet: the journal as one readable file (Markdown or a web page) or as its raw lines (JSON Lines,
 * one line per entry, with the fingerprints, for anyone who wants to check them). Built only from the saved lines, which
 * were masked when they were written, so it costs no tokens and asks Claude nothing.
 *
 * Lines show in the order they were written, which is the order things happened; a heading starts each run of one
 * session's lines (two sessions working at once alternate), and the journal's own notes (paused, resumed, gaps) show
 * where they happened under a heading of their own.
 */

export type PacketFormat = 'md' | 'html' | 'jsonl';

export interface PacketInput {
  project: string;
  /** The lines to show (all the filter takes, or the first ones for a preview). */
  entries: Entry[];
  /** Counts of everything the filter takes (store.ts stats), so a preview's heading is the whole packet's. */
  stats: Stats;
  /** The kinds the person chose to include. */
  kinds: ReadonlyArray<JournalKind>;
  from?: number;
  to?: number;
  /** The fingerprint check; null for a preview (checked when the file is made). */
  check: ChainCheck | null;
  now: number;
  /** Each session's tokens (the highest any of its replies recorded), over the whole filter. */
  tokens?: Record<string, number>;
  /** Format times in this time zone (the server's, by default). */
  timeZone?: string;
}

/** What the packet can't show, said in the packet itself (and in Help). */
export const LIMITS_TEXT = [
  'This journal shows only what happened in CodeWorks on this server: code typed or pasted in from elsewhere, or work in another account, does not show. It is a record to support a conversation about how the work was made, never a score or an accusation.',
  "Text that looked like a key or password was hidden, along with very long lines, steps that touched a file that can hold keys, and the query part of web addresses. Steps are kept as one-line labels, never a file's contents or a command's output; but Claude's replies (up to about 4,000 characters each) can quote files and output, and the prompts can hold whatever was pasted in.",
  'Each line carries a fingerprint (SHA-256) of itself and the line before it, so a line changed or taken out in the middle shows when the fingerprints are checked. Lines taken off the end, or a journal deleted and started again, still check, and whoever controls this server could rewrite the whole journal. So the fingerprints catch careless or accidental changes, not a determined one, unless the newest fingerprint was handed to someone else at the time.',
];

const name = (project: string) => path.basename(project) || project;

/** The date formatters, made once per packet (making one per line costs seconds on a big journal). */
function formatters(tz?: string) {
  const day = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const clock = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
  return { when: (ts: number) => day.format(new Date(ts)), time: (ts: number) => clock.format(new Date(ts)) };
}
type Fmt = ReturnType<typeof formatters>;

/** The packet's file name: the project's name and the day it was made (this server's own day, as the packet's times). */
export function packetName(project: string, format: PacketFormat, now: number): string {
  const base = name(project).replace(/[^A-Za-z0-9._-]+/g, '_') || 'project';
  return `${base}-work-journal-${dayOf(new Date(now))}.${format}`;
}

/** Who a line is from, in the packet's words. */
function speaker(e: Entry): string {
  switch (e.kind) {
    case 'prompt': return e.detail?.from === 'helper' ? 'Prompt from another Claude session' : e.detail?.from === 'codeworks' ? 'Prompt CodeWorks sent' : 'You';
    case 'answer': return 'Your answer';
    case 'reply': return 'Claude';
    case 'step': return e.detail?.helper ? 'Step (helper)' : 'Step';
    case 'commit': return 'Commit';
    case 'test': return 'Check';
    case 'refusal': return 'Refusal';
    case 'session': return 'Session';
    case 'note': return 'Journal note';
  }
}
const quoted = (k: JournalKind) => k === 'prompt' || k === 'reply' || k === 'answer';

/** Runs of one session's lines (or of the journal's own notes), in the order written. */
function runs(entries: Entry[]): Array<{ session: string; lines: Entry[] }> {
  const out: Array<{ session: string; lines: Entry[] }> = [];
  for (const e of entries) {
    const last = out[out.length - 1];
    if (last && last.session === e.session) last.lines.push(e); else out.push({ session: e.session, lines: [e] });
  }
  return out;
}

/** Each session's tokens: the highest count its replies recorded (each records the session's total so far). */
export function sessionTokens(entries: Iterable<Entry>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of entries) if (typeof e.detail?.tokens === 'number') out[e.session] = Math.max(out[e.session] ?? 0, e.detail.tokens as number);
  return out;
}

function runHeading(session: string, firstTs: number, f: Fmt, tokens: Record<string, number>, seen: Set<string>): string {
  if (!session) return `Journal note · ${f.when(firstTs)}`;
  const again = seen.has(session);
  seen.add(session);
  const t = tokens[session];
  return `Session ${session.slice(0, 8)}${again ? ' (continued)' : ''} · ${f.when(firstTs)}${t && !again ? ` · ${t.toLocaleString('en-US')} tokens` : ''}`;
}

function headLines(p: PacketInput, f: Fmt): { title: string; facts: string[]; inside: string[]; left: string[]; chain: string } {
  const s = p.stats;
  const range = s.first !== null && s.last !== null ? `${f.when(s.first)} to ${f.when(s.last)}` : 'no lines';
  const chosen = new Set(p.kinds);
  const inside = JOURNAL_KINDS.filter((k) => chosen.has(k)).map((k) => `${KIND_LABELS[k]}: ${s.counts[k]}`);
  const left = JOURNAL_KINDS.filter((k) => !chosen.has(k)).map((k) => KIND_LABELS[k]);
  const period = p.from !== undefined || p.to !== undefined
    ? `Period chosen: ${p.from !== undefined ? f.when(p.from) : 'the start'} to ${p.to !== undefined ? f.when(p.to) : 'now'}.`
    : 'Period: the whole journal.';
  const c = p.check;
  const trimmed = c?.trimmed ? ' The journal starts after lines that are gone, so the check starts at the first line kept. The keeping rule removes old lines (older than the days set in Settings); lines deleted from the start another way look the same.' : '';
  const chain = !c ? 'Fingerprints: checked when the file is made.'
    : c.ok ? `Fingerprints checked when this file was made: all ${c.checked} lines of the journal match.${trimmed} Newest fingerprint: ${c.head || '(none)'}`
      : `Fingerprints checked when this file was made: line ${c.brokenAt} of the journal does not match, so the journal was changed after it was written.${trimmed}`;
  return {
    title: `Work journal: ${name(p.project)}`,
    facts: [`Made ${f.when(p.now)} by CodeWorks.`, period, `${s.entries} lines in ${s.sessions} session${s.sessions === 1 ? '' : 's'}, ${range}.`],
    inside, left, chain,
  };
}

/** Markdown text with nothing a Markdown reader would take as HTML or a tag. */
const mdText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** Markdown: a heading per run of a session's lines, one bullet per line, the person's and Claude's words as quotes. */
export function packetMarkdown(p: PacketInput): string {
  const f = formatters(p.timeZone);
  const h = headLines(p, f);
  const out: string[] = [`# ${mdText(h.title)}`, '', ...h.facts.map((x) => `${x}  `), '', '## What is inside', '', ...h.inside.map((x) => `- ${x}`)];
  if (h.left.length) out.push('', 'Left out by choice:', '', ...h.left.map((x) => `- ${x}`));
  out.push('', '## What this can and can\'t show', '', ...LIMITS_TEXT.flatMap((t) => [t, '']), h.chain, '');
  const tokens = p.tokens ?? sessionTokens(p.entries);
  const seen = new Set<string>();
  for (const r of runs(p.entries)) {
    out.push(`## ${runHeading(r.session, r.lines[0].ts, f, tokens, seen)}`, '');
    for (const e of r.lines) {
      const mode = e.mode && e.mode !== 'default' ? ` _(mode: ${mdText(e.mode)})_` : '';
      const head = `- ${f.time(e.ts)} **${speaker(e)}**${mode}:`;
      if (quoted(e.kind)) out.push(head, ...mdText(e.text).split('\n').map((l) => `  > ${l}`));
      else out.push(`${head} ${mdText(e.text).replace(/\n/g, ' ')}`);
    }
    out.push('');
  }
  return out.join('\n');
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** A web page with nothing that runs: no scripts, no outside files, its own small style. */
export function packetHtml(p: PacketInput): string {
  const f = formatters(p.timeZone);
  const h = headLines(p, f);
  const parts: string[] = [
    '<!DOCTYPE html>', '<html lang="en"><head><meta charset="utf-8">',
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\">",
    `<title>${esc(h.title)}</title>`,
    '<style>body{font:15px/1.5 system-ui,sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;color:#1b1b1b}h1{font-size:1.6rem}h2{font-size:1.15rem;margin-top:2rem;border-bottom:1px solid #ccc}'
      + 'ol{list-style:none;padding:0}li{margin:.35rem 0}.t{color:#555;font-variant-numeric:tabular-nums;margin-right:.5rem}.k{font-weight:600}'
      + 'blockquote{margin:.25rem 0 .5rem 1.5rem;padding:.25rem .75rem;border-left:3px solid #8aa;white-space:pre-wrap;background:#f6f8f8}.limits p{color:#333}code{word-break:break-all}</style>',
    '</head><body>', `<h1>${esc(h.title)}</h1>`, ...h.facts.map((x) => `<p>${esc(x)}</p>`),
    '<h2>What is inside</h2><ul>', ...h.inside.map((x) => `<li>${esc(x)}</li>`), '</ul>',
  ];
  if (h.left.length) parts.push('<p>Left out by choice:</p><ul>', ...h.left.map((x) => `<li>${esc(x)}</li>`), '</ul>');
  parts.push('<h2>What this can and can\'t show</h2><div class="limits">', ...LIMITS_TEXT.map((t) => `<p>${esc(t)}</p>`), `<p><code>${esc(h.chain)}</code></p></div>`);
  const tokens = p.tokens ?? sessionTokens(p.entries);
  const seen = new Set<string>();
  for (const r of runs(p.entries)) {
    parts.push(`<h2>${esc(runHeading(r.session, r.lines[0].ts, f, tokens, seen))}</h2><ol>`);
    for (const e of r.lines) {
      const mode = e.mode && e.mode !== 'default' ? ` <em>(mode: ${esc(e.mode)})</em>` : '';
      const head = `<span class="t">${esc(f.time(e.ts))}</span><span class="k">${esc(speaker(e))}</span>${mode}: `;
      parts.push(quoted(e.kind) ? `<li>${head}<blockquote>${esc(e.text)}</blockquote></li>` : `<li>${head}${esc(e.text)}</li>`);
    }
    parts.push('</ol>');
  }
  parts.push('</body></html>', '');
  return parts.join('\n');
}

/** The raw lines: one JSON object per line, every field the fingerprint is worked out from (store.ts fingerprint). */
export function packetJsonl(p: PacketInput): string {
  return p.entries.map((e, i) => JSON.stringify({
    n: i + 1, ts: e.ts, at: new Date(e.ts).toISOString(), session: e.session, kind: e.kind, text: e.text,
    detail: e.detailText, mode: e.mode, prev: e.prev, hash: e.hash,
  })).join('\n') + (p.entries.length ? '\n' : '');
}

export function packet(format: PacketFormat, p: PacketInput): { text: string; type: string } {
  if (format === 'html') return { text: packetHtml(p), type: 'text/html; charset=utf-8' };
  if (format === 'jsonl') return { text: packetJsonl(p), type: 'application/x-ndjson; charset=utf-8' };
  return { text: packetMarkdown(p), type: 'text/markdown; charset=utf-8' };
}
