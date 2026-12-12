import path from 'node:path';
import type { RawStep, StepDetail } from '../../services/stepDetail.js';
import { redact, touchesSecret } from '../../services/stepDetail.js';
import { stepTouchesSecret } from '../work-journal/record.js';

/**
 * The Replay window's own masking for the two things the Conversation window never shows: an edit's removed and
 * added text, and a file's text as a restore point kept it. A replay can be looked at by someone else (a teacher, a client),
 * so everything goes through `redact` (services/stepDetail.ts: key shapes, NAME=value, logins in addresses, lines that look
 * like a key, very long lines), masked whole and only then cut to whole lines. An edit is withheld whenever its step is
 * (the one check: services/stepDetail.ts shownStep, so an edit never shows where the step's own detail doesn't), and so
 * is an edit or file whose path or input names a file that can hold keys, or
 * anything too big to check. Every doubt hides it.
 */

/** The most of one edit part or file that is checked at all; over it, it is withheld. */
export const CHECK_MAX = 256 * 1024;
/** The most shown of one edit part, and of one file, after masking (whole lines). */
export const PART_SHOWN = 8000;
export const FILE_SHOWN = 64 * 1024;

export const WITHHELD_KEYS = 'Hidden: this names a file that can hold keys or passwords, so the Replay window doesn\'t show its text.';
export const WITHHELD_BIG = 'Hidden: too big for CodeWorks to check for keys, so it isn\'t shown.';
/** The most parts of one MultiEdit shown; past them, the edit says how many were left out. */
export const MAX_PARTS = 100;

/** Whole lines only, at most `max` characters, after masking. */
function cut(text: string, max: number): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false };
  const out: string[] = [];
  let used = 0;
  for (const l of text.split('\n')) {
    if (used + l.length + 1 > max) break;
    out.push(l);
    used += l.length + 1;
  }
  return { text: out.join('\n'), cut: true };
}

/** Text masked whole, then cut. Null when it is too big to check. */
function masked(text: string, max: number): { text: string; cut: boolean } | null {
  if (text.length > CHECK_MAX) return null;
  return cut(redact(text), max);
}

export interface EditPart { removed: string; added: string; cut: boolean }
export interface ShownEdit { path: string; parts: EditPart[]; withheld?: string; /** MultiEdit parts past MAX_PARTS, not shown. */ partsLeftOut?: number }

const EDITS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * An edit step's removed and added text, masked; null for a step that isn't an edit. `step`: the step as shownStep showed it
 * (withheld there: withheld here).
 */
export function shownEdit(raw: RawStep, step: Pick<StepDetail, 'withheld'>, words?: string[]): ShownEdit | null {
  if (!EDITS.has(raw.name)) return null;
  const i = raw.input;
  const file = str(i.file_path) || str(i.notebook_path);
  const pathShown = redact(file).replace(/\s+/g, ' ').trim().slice(0, 500);
  const full = file && raw.cwd && !path.isAbsolute(file) ? path.resolve(raw.cwd, file) : file;
  if (step.withheld) return { path: pathShown, parts: [], withheld: step.withheld };
  if (stepTouchesSecret(i, raw.cwd ?? '', words) || touchesSecret(full, words)) return { path: pathShown, parts: [], withheld: WITHHELD_KEYS };
  const edits = raw.name === 'MultiEdit' && Array.isArray(i.edits) ? i.edits : [];
  const pairs: Array<[string, string]> = raw.name === 'Write' ? [['', str(i.content)]]
    : raw.name === 'NotebookEdit' ? [['', str(i.new_source)]]
      : raw.name === 'MultiEdit' ? edits.slice(0, MAX_PARTS).map((e) => { const o = (e && typeof e === 'object' ? e : {}) as Record<string, unknown>; return [str(o.old_string), str(o.new_string)] as [string, string]; })
        : [[str(i.old_string), str(i.new_string)]];
  const parts: EditPart[] = [];
  for (const [a, b] of pairs) {
    const ra = masked(a, PART_SHOWN), rb = masked(b, PART_SHOWN);
    if (!ra || !rb) return { path: pathShown, parts: [], withheld: WITHHELD_BIG };
    parts.push({ removed: ra.text, added: rb.text, cut: ra.cut || rb.cut });
  }
  return { path: pathShown, parts, ...(edits.length > MAX_PARTS ? { partsLeftOut: edits.length - MAX_PARTS } : {}) };
}

export interface ShownFile { path: string; text: string; cut: boolean; withheld?: string; note?: string }

/** A path as the browser may see it: masked. */
export const shownPath = (rel: string) => redact(rel).replace(/\s+/g, ' ').trim();

/**
 * A file's text as a restore point kept it, masked; withheld for a key file's name (checked on the path in the project and on
 * the full path, `folder` + `rel`), a binary, a link, or one too big.
 */
export function shownFile(folder: string, rel: string, f: { then: string; binary?: boolean; tooLarge?: boolean; link?: boolean }, words?: string[]): ShownFile {
  const path = shownPath(rel);
  const full = `${folder.replace(/\/+$/, '')}/${rel}`;
  if (touchesSecret(rel, words) || touchesSecret(`./${rel}`, words) || touchesSecret(full, words)) return { path, text: '', cut: false, withheld: WITHHELD_KEYS };
  if (f.link) return { path, text: '', cut: false, note: 'A link, not a file: its target isn\'t shown.' };
  if (f.binary) return { path, text: '', cut: false, note: 'A binary file: no text to show.' };
  if (f.tooLarge) return { path, text: '', cut: false, withheld: WITHHELD_BIG };
  const m = masked(f.then, FILE_SHOWN);
  if (!m) return { path, text: '', cut: false, withheld: WITHHELD_BIG };
  return { path, text: m.text, cut: m.cut };
}
