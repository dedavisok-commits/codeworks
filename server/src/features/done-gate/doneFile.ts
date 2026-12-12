/**
 * The Done gate's file: <project>/.codeworks/plan/done.md, a plain file saying what "done" means for the project.
 * Pure: nothing here reads or writes a file. The parser is tolerant (a BOM, CRLF, headings, comments, a leading "- ") and
 * never throws: what it does not understand comes back as a warning, and the gate runs only what it did understand.
 *
 *   # Done means
 *   test: npm test              the command that runs the tests (one line)
 *   lint: npm run lint          the command that checks the code style (one line)
 *   style: yes                  also run the Style guide check (needs a saved style guide)
 *   requirements: yes           also ask that every Requirement is marked met (marked by Claude, never proof)
 *   writable: no                yes lets the commands write inside the project (they can't by default: see lib/commandRunner.ts)
 *   tries: 3                    how many times a turn is sent back before it is handed to the person (1 to 5)
 *   minutes: 10                 how long all the checks may take together (1 to 10)
 */

export const DONE_FILE = '.codeworks/plan/done.md';
export const DONE_LIMITS = { command: 1000, tries: { min: 1, def: 3, max: 5 }, minutes: { min: 1, def: 10, max: 10 }, bytes: 64 * 1024 } as const;

export interface DoneSpec {
  /** The test command, or null for none. */
  test: string | null;
  /** The lint command, or null for none. */
  lint: string | null;
  /** Run the Style guide check. */
  style: boolean;
  /** Ask that every Requirement is marked met. */
  requirements: boolean;
  /** The commands may write inside the project (under bubblewrap the project is read-only otherwise). */
  writable: boolean;
  /** Times a turn is sent back before the person gets it. */
  tries: number;
  /** Minutes all the checks may take together. */
  minutes: number;
}

export interface DoneRead {
  spec: DoneSpec;
  /** Plain-words problems: lines not understood, values brought into range, a command left out. */
  warnings: string[];
  /** The file names nothing to check (no command, no style check, no requirements). */
  empty: boolean;
}

export const NO_SPEC: DoneSpec = { test: null, lint: null, style: false, requirements: false, writable: false, tries: DONE_LIMITS.tries.def, minutes: DONE_LIMITS.minutes.def };

const KEYS = ['test', 'lint', 'style', 'requirements', 'writable', 'tries', 'minutes'] as const;
type Key = (typeof KEYS)[number];
const YES = /^(yes|y|true|on|1)$/i;
const NO = /^(no|n|false|off|0)$/i;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;

/** Reads the file's text (null: no file). Never throws. */
export function parseDone(text: string | null): DoneRead {
  const spec: DoneSpec = { ...NO_SPEC };
  const warnings: string[] = [];
  const seen = new Set<Key>();
  const body = text ?? '';
  const lines = (body.charCodeAt(0) === 0xfeff ? body.slice(1) : body).split(/\r\n|\r|\n/);
  let inComment = false;
  let inCode = false;
  lines.forEach((raw, i) => {
    const at = `Line ${i + 1}`;
    let line = raw.trim();
    if (inComment) { if (line.includes('-->')) { inComment = false; line = line.slice(line.indexOf('-->') + 3).trim(); } else return; }
    if (line.startsWith('```')) { inCode = !inCode; return; }
    if (inCode) return;
    if (line.startsWith('<!--')) { if (!line.includes('-->')) inComment = true; return; }
    if (!line || line.startsWith('#')) return;
    line = line.replace(/^[-*+]\s+/, '');
    const m = /^([A-Za-z]+)\s*:\s*(.*)$/.exec(line);
    if (!m) { warnings.push(`${at} isn't "name: value", so it is ignored.`); return; }
    const key = m[1].toLowerCase() as Key;
    if (!KEYS.includes(key)) { warnings.push(`${at}: "${m[1]}" isn't something the gate knows (${KEYS.join(', ')}), so it is ignored.`); return; }
    if (seen.has(key)) { warnings.push(`${at}: "${key}" is given twice; the first one counts.`); return; }
    seen.add(key);
    let value = m[2].trim();
    if (key === 'test' || key === 'lint') {
      if (/^`[^`]*`$/.test(value)) value = value.slice(1, -1).trim();
      if (!value || /^(none|no|-)$/i.test(value)) return;
      if (CONTROL.test(value)) { warnings.push(`${at}: the ${key} command has a control character in it, so it is left out.`); return; }
      if (value.length > DONE_LIMITS.command) { warnings.push(`${at}: the ${key} command is longer than ${DONE_LIMITS.command} characters, so it is left out.`); return; }
      spec[key] = value;
    } else if (key === 'style' || key === 'requirements' || key === 'writable') {
      if (YES.test(value)) spec[key] = true;
      else if (NO.test(value) || !value) spec[key] = false;
      else warnings.push(`${at}: ${key} is yes or no, so "${value.slice(0, 30)}" is ignored.`);
    } else {
      const lim = DONE_LIMITS[key];
      const n = Number(value);
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(n)) { warnings.push(`${at}: ${key} is a whole number, so "${value.slice(0, 30)}" is ignored.`); return; }
      const clamped = Math.min(lim.max, Math.max(lim.min, n));
      if (clamped !== n) warnings.push(`${at}: ${key} is kept between ${lim.min} and ${lim.max}, so ${n} counts as ${clamped}.`);
      spec[key] = clamped;
    }
  });
  return { spec, warnings, empty: !spec.test && !spec.lint && !spec.style && !spec.requirements };
}

/** The spec as the file would say it: also the form two specs are compared in. */
export function formatSpec(s: DoneSpec): string {
  return [
    `test: ${s.test ?? 'none'}`, `lint: ${s.lint ?? 'none'}`, `style: ${s.style ? 'yes' : 'no'}`,
    `requirements: ${s.requirements ? 'yes' : 'no'}`, `writable: ${s.writable ? 'yes' : 'no'}`, `tries: ${s.tries}`, `minutes: ${s.minutes}`,
  ].join('\n');
}

export const sameSpec = (a: DoneSpec, b: DoneSpec): boolean => formatSpec(a) === formatSpec(b);

/** What a new done.md starts as: how the file works, then the choices to fill in. */
export function doneTemplate(): string {
  return [
    '<!--',
    'What "done" means for this project, checked by CodeWorks (Plan window, Done tab) when a turn that changed files ends.',
    'CodeWorks runs the commands itself and sends the turn back with what fails. Only the commands a person approved in',
    'the Done tab run: changing this file does nothing until the change is approved there.',
    '-->',
    '# Done means',
    '',
    'test: none',
    'lint: none',
    'style: no',
    'requirements: no',
    'writable: no',
    `tries: ${DONE_LIMITS.tries.def}`,
    `minutes: ${DONE_LIMITS.minutes.def}`,
    '',
  ].join('\n');
}
