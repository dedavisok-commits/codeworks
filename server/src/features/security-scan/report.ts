import { fstatSync } from 'node:fs';
import { listAt, openDirInside, tryReadFileAt, withDirInside } from '../../lib/safeFs.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { FINDING_RE, FOLDER_RE } from './text.js';

/**
 * Reads what the Claude Security plugin wrote into a project: its `CLAUDE-SECURITY-<timestamp>/` folders (a Markdown report, a
 * `.jsonl` file with one finding a line, a SARIF file and a revision stamp). The plugin's docs list a finding's number, severity and
 * recommendation but not the exact field names, so a line is read defensively: a few likely names for each field, anything else
 * ignored, a line that is not JSON skipped, and when no line can be read the Markdown report is offered as plain text.
 *
 * Everything in a project folder is written by sessions, so it is all data: folders are opened part by part without following links,
 * files are read as plain regular files with a size cap, every string is cut to a short length before any pattern runs over it and
 * masked (whole text first, cut after) before it leaves this file, and a finding's number is kept only when it matches FINDING_RE.
 */

export const MAX_REPORTS = 20;
export const MAX_JSONL_BYTES = 2 * 1024 * 1024;
export const MAX_MD_BYTES = 512 * 1024;
export const MAX_LINES = 5000;
export const MAX_LINE_CHARS = 20_000;
export const MAX_FINDINGS = 500;
export const MAX_TITLE = 160;
export const MAX_MD_SHOWN = 6000;
export const HIDDEN = '(hidden: it looked like a key or a password)';

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info' | 'unknown';
export interface Finding { id: string | null; severity: Severity; title: string; file: string | null; line: number | null }
export interface Report {
  folder: string;
  at: number;
  findings: Finding[];
  /** Findings past MAX_FINDINGS, lines past MAX_LINES or bytes past MAX_JSONL_BYTES: not listed. */
  more: boolean;
  /** No finding could be read from the .jsonl file (or there is none): `markdown` holds the report as plain text instead. */
  unreadable: boolean;
  markdown: string | null;
  /** The commit the report says it was made at, when the stamp could be read. */
  commit: string | null;
}

/** Control characters other than a line break are dropped; runs of blanks become one space. Cut first (so a regex never meets a long text), masked after. */
export function plain(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  const cut = v.slice(0, max * 4).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  if (!cut) return '';
  const r = redactThenCut(cut, max, { lineCut: 'ellipsis' });
  if (r.hiddenLine || r.stillSecret || (!r.cut && r.text !== cut)) return HIDDEN;
  return r.text;
}

const SEVERITIES: Record<string, Severity> = {
  critical: 'critical', high: 'high', error: 'high', medium: 'medium', moderate: 'medium', warning: 'medium', low: 'low', note: 'low', info: 'info', informational: 'info',
};
export const severityOf = (v: unknown): Severity => (typeof v === 'string' ? SEVERITIES[v.trim().slice(0, 20).toLowerCase()] ?? 'unknown' : 'unknown');
/** The Error inbox's level for a severity. */
export const levelOf = (s: Severity): 'error' | 'warning' | 'notice' => (s === 'critical' || s === 'high' ? 'error' : s === 'low' || s === 'info' ? 'notice' : 'warning');

const first = (o: Record<string, unknown>, names: string[]): unknown => { for (const n of names) if (Object.hasOwn(o, n) && o[n] !== null && o[n] !== undefined) return o[n]; return undefined; };
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

/** One .jsonl line as a finding, or null when it is not an object with something to show. */
export function findingOf(raw: unknown): Finding | null {
  const o = obj(raw);
  if (!o) return null;
  const loc = obj(first(o, ['location', 'loc'])) ?? {};
  const idRaw = first(o, ['id', 'ID', 'finding_id', 'findingId']);
  const id = typeof idRaw === 'string' && FINDING_RE.test(idRaw.trim()) ? idRaw.trim() : null;
  const title = plain(first(o, ['title', 'name', 'summary', 'vulnerability', 'description', 'message']), MAX_TITLE);
  if (!title && !id) return null;
  const fileRaw = first(o, ['file', 'path', 'filename', 'file_path']) ?? first(loc, ['file', 'path', 'uri']);
  const lineRaw = first(o, ['line', 'start_line', 'startLine']) ?? first(loc, ['line', 'start_line', 'startLine']);
  const line = typeof lineRaw === 'number' && Number.isSafeInteger(lineRaw) && lineRaw >= 1 && lineRaw <= 10_000_000 ? lineRaw : null;
  return {
    id, severity: severityOf(first(o, ['severity', 'level', 'risk'])), title: title || `Finding ${id}`,
    file: typeof fileRaw === 'string' && fileRaw.length <= 500 && !fileRaw.includes('\0') ? fileRaw : null, line,
  };
}

/** The lines of a .jsonl file's text as findings. Pure; the caps are MAX_LINES, MAX_LINE_CHARS and MAX_FINDINGS. */
export function parseJsonl(text: string): { findings: Finding[]; more: boolean; lines: number; unparsed: number } {
  const findings: Finding[] = [];
  let more = false;
  let lines = 0;
  let unparsed = 0;
  let at = 0;
  while (at < text.length) {
    if (lines >= MAX_LINES) { more = true; break; }
    let nl = text.indexOf('\n', at);
    if (nl < 0) nl = text.length;
    const line = text.slice(at, nl);
    at = nl + 1;
    lines++;
    if (!line.trim()) continue;
    if (line.length > MAX_LINE_CHARS) { unparsed++; continue; }
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { unparsed++; continue; }
    const f = findingOf(parsed);
    if (!f) continue;
    if (findings.length >= MAX_FINDINGS) { more = true; break; }
    findings.push(f);
  }
  return { findings, more, lines, unparsed };
}

/** The report folders in a project, newest name first (the plugin names them by timestamp). Folders that are links or not plain folders are left out. */
export function listReports(project: string): string[] {
  let names: string[];
  try { names = withDirInside(project, '', (d) => listAt(d)) ?? []; } catch { return []; }
  const out: string[] = [];
  for (const n of names.filter((x) => FOLDER_RE.test(x)).sort().reverse()) {
    let ok = false;
    try { const h = openDirInside(project, n); if (h) { h.close(); ok = true; } } catch { /* a link or a file: not a report */ }
    if (ok) out.push(n);
    if (out.length >= MAX_REPORTS) break;
  }
  return out;
}

/** The report in `folder` (already matched against FOLDER_RE by the caller; checked again here), or null when it is not a plain folder in the project. */
export function readReport(project: string, folder: string): Report | null {
  if (!FOLDER_RE.test(folder)) return null;
  try {
    return withDirInside(project, folder, (dir) => {
      const names = listAt(dir).sort();
      const at = Math.floor(fstatSync(dir.fd).mtimeMs);
      const jsonl = names.find((n) => /\.jsonl$/i.test(n));
      const md = names.find((n) => /\.md$/i.test(n));
      const stamp = names.find((n) => /(revision|commit|stamp)/i.test(n) && !/\.(jsonl|sarif|patch|md)$/i.test(n));
      let findings: Finding[] = [];
      let more = false;
      // Unreadable: no findings file, one that could not be read, or one whose lines could not be read and gave no finding. A file that
      // read fine and holds no finding (a clean scan) is not unreadable.
      let unreadable = true;
      if (jsonl) {
        // A file over the cap is read up to it, cut back to its last whole line, and listed as having more.
        const r = tryReadFileAt(dir, jsonl, MAX_JSONL_BYTES, undefined, true);
        if (r.ok) {
          const data = r.cut ? r.data.subarray(0, r.data.lastIndexOf(0x0a) + 1) : r.data;
          const p = parseJsonl(data.toString('utf8'));
          ({ findings, more } = p);
          if (r.cut) more = true;
          // A file cut at the cap that gave no finding is not a clean scan either.
          unreadable = findings.length === 0 && (p.unparsed > 0 || r.cut === true);
        }
      }
      let markdown: string | null = null;
      // With no finding listed, the Markdown report is shown (it says what the scan found, or why nothing).
      if (findings.length === 0 && md) {
        const r = tryReadFileAt(dir, md, MAX_MD_BYTES);
        if (r.ok) {
          const t = r.data.toString('utf8').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, ' ');
          const m = redactThenCut(t, MAX_MD_SHOWN, { lineCut: 'drop' });
          markdown = m.text;
        }
      }
      let commit: string | null = null;
      if (stamp) {
        const r = tryReadFileAt(dir, stamp, 4096);
        if (r.ok) commit = /\b[0-9a-f]{40}\b/.exec(r.data.toString('utf8'))?.[0] ?? null;
      }
      return { folder, at, findings, more, unreadable, markdown, commit };
    });
  } catch { return null; }
}
