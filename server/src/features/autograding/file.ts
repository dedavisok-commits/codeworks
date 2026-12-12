import { Worker } from 'node:worker_threads';
import { GRADING_LIMITS as L } from './assumptions.js';

/**
 * The grading file: <project>/grading.json, written by the teacher and shipped with the assignment's starter files.
 * Pure: nothing here reads a file or runs a program. A command is a LIST OF WORDS, never a shell line: `shellLine` turns the
 * words into one line in which every word is single-quoted, so nothing in a word (a pipe, `$(...)`, a redirect) is read by the
 * shell. A teacher who wants a pipe puts it in a small script and names the script.
 *
 *   { "schema": 1, "title": "Sorting",
 *     "tests": [
 *       { "title": "the program runs", "command": ["python3", "main.py"], "timeout": 10, "points": 2 },
 *       { "title": "sorts 3 2 1", "kind": "output", "command": ["python3", "main.py", "3", "2", "1"],
 *         "expect": "1 2 3", "match": "exact", "points": 3 } ] }
 *
 * `kind` "command" (default): exit code 0 passes. `kind` "output": exit code 0 AND the output matches `expect` (`match`:
 * "included" (default), "exact" (the whole output, line ends and trailing space ignored) or "regex"). A test has no input: its
 * standard input is closed.
 */

export const GRADING_FILE = 'grading.json';
export const GRADING_SCHEMA = 1;

export interface GradingTest {
  title: string;
  kind: 'command' | 'output';
  command: string[];
  /** Seconds before the test is stopped. */
  timeout: number;
  points: number;
  expect?: string;
  match?: 'included' | 'exact' | 'regex';
}
export interface GradingFile {
  schema: 1;
  title: string;
  tests: GradingTest[];
  /** The teacher's files and folders the approval covers (hashed whole). Absent: the files the commands name are covered, and the tab says so. */
  files?: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/;
const oneLine = (s: string) => !/[\u0000-\u001f\u007f]/.test(s);
/** A regex whose repeated group holds a repeat again ((a+)+, (.*)*, (a|a)*): the shape that blows up on a near miss. Refused. */
const NESTED_REPEAT = /\((?:[^()\\]|\\.)*(?:[+*}]|\|)(?:[^()\\]|\\.)*\)\s*[+*{]/;

export function parseGrading(text: string): { file: GradingFile; warnings: string[] } | { problem: string } {
  if (Buffer.byteLength(text, 'utf8') > L.fileBytes) return { problem: `${'grading.json'} is over ${L.fileBytes / 1024} KB` };
  let v: unknown;
  try { v = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); } catch (e) { return { problem: `grading.json is not valid JSON (${(e as Error).message.slice(0, 80)})` }; }
  if (!isObj(v)) return { problem: 'grading.json must be a JSON object' };
  const warnings: string[] = [];
  if (v.schema !== GRADING_SCHEMA) return { problem: `grading.json needs "schema": ${GRADING_SCHEMA}` };
  for (const k of Object.keys(v)) if (!['schema', 'title', 'tests', 'files'].includes(k)) warnings.push(`"${k}" is not something Autograding knows, so it is ignored`);
  const title = typeof v.title === 'string' ? v.title.trim() : '';
  if (!title || title.length > L.titleChars || !oneLine(title)) return { problem: `"title" is a short line of text (up to ${L.titleChars} characters)` };
  if (!Array.isArray(v.tests) || !v.tests.length || v.tests.length > L.tests) return { problem: `"tests" is a list of 1 to ${L.tests} tests` };
  let files: string[] | undefined;
  if (v.files !== undefined) {
    if (!Array.isArray(v.files) || v.files.length > L.coveredEntries) return { problem: `"files" is a list of up to ${L.coveredEntries} files and folders of the teacher's, such as ["tests/"]` };
    files = [];
    for (const f of v.files) {
      const clean = typeof f === 'string' ? f.replace(/^\.\//, '').replace(/\/+$/, '') : '';
      if (!clean || clean.length > 200 || CONTROL.test(clean) || clean.startsWith('/') || clean.split('/').some((x) => x === '..' || x === '' || x === '.git' || x === '.codeworks')) return { problem: `"files": "${String(f).slice(0, 40)}" is not a file or folder inside the project (no leading /, no .., not .git or .codeworks)` };
      if (!files.includes(clean)) files.push(clean);
    }
  }
  const tests: GradingTest[] = [];
  let seconds = 0;
  let total = 0;
  for (let i = 0; i < v.tests.length; i++) {
    const t = v.tests[i];
    const at = `Test ${i + 1}`;
    if (!isObj(t)) return { problem: `${at} must be an object` };
    for (const k of Object.keys(t)) if (!['title', 'kind', 'command', 'timeout', 'points', 'expect', 'match'].includes(k)) warnings.push(`${at}: "${k}" is not something Autograding knows, so it is ignored`);
    const tt = typeof t.title === 'string' ? t.title.trim() : '';
    if (!tt || tt.length > L.titleChars || !oneLine(tt)) return { problem: `${at}: "title" is a short line of text (up to ${L.titleChars} characters)` };
    if (tests.some((x) => x.title === tt)) return { problem: `${at}: the title "${tt.slice(0, 40)}" is used twice` };
    const kind = t.kind === undefined ? 'command' : t.kind;
    if (kind !== 'command' && kind !== 'output') return { problem: `${at}: "kind" is "command" or "output"` };
    if (!Array.isArray(t.command) || !t.command.length || t.command.length > L.commandWords) return { problem: `${at}: "command" is a list of 1 to ${L.commandWords} words, such as ["python3", "main.py"]. It is not a shell line.` };
    for (const w of t.command) if (typeof w !== 'string' || !w.length || w.length > L.wordChars || CONTROL.test(w)) return { problem: `${at}: every word of "command" is a short piece of plain text (up to ${L.wordChars} characters, no control characters)` };
    let timeout: number = L.timeoutSeconds.def;
    if (t.timeout !== undefined) {
      if (!Number.isInteger(t.timeout) || (t.timeout as number) < L.timeoutSeconds.min || (t.timeout as number) > L.timeoutSeconds.max) return { problem: `${at}: "timeout" is a whole number of seconds from ${L.timeoutSeconds.min} to ${L.timeoutSeconds.max}` };
      timeout = t.timeout as number;
    }
    let points = 1;
    if (t.points !== undefined) {
      if (!Number.isInteger(t.points) || (t.points as number) < 0 || (t.points as number) > L.points.max) return { problem: `${at}: "points" is a whole number from 0 to ${L.points.max}` };
      points = t.points as number;
    }
    const test: GradingTest = { title: tt, kind, command: t.command as string[], timeout, points };
    if (kind === 'output') {
      if (typeof t.expect !== 'string' || !t.expect.length || t.expect.length > (t.match === 'regex' ? L.regexChars : L.expectChars) || t.expect.includes('\0')) return { problem: `${at}: an "output" test needs "expect", a text of up to ${t.match === 'regex' ? L.regexChars : L.expectChars} characters` };
      const match = t.match === undefined ? 'included' : t.match;
      if (match !== 'included' && match !== 'exact' && match !== 'regex') return { problem: `${at}: "match" is "included", "exact" or "regex"` };
      if (match === 'regex') {
        if (NESTED_REPEAT.test(t.expect)) return { problem: `${at}: the pattern repeats a part that repeats or chooses (like (a+)+ or (a|b)*), which can hang a run, so it is refused. Write it another way.` };
        try { new RegExp(t.expect, 'm'); } catch (e) { return { problem: `${at}: "expect" is not a valid pattern (${(e as Error).message.slice(0, 60)})` }; }
      }
      test.expect = t.expect;
      test.match = match;
    } else if (t.expect !== undefined || t.match !== undefined) warnings.push(`${at}: "expect" and "match" only count for "kind": "output", so they are ignored`);
    seconds += timeout;
    total += points;
    tests.push(test);
  }
  if (seconds > L.totalSeconds) return { problem: `The time limits add up to ${seconds} seconds; all the tests together may take at most ${L.totalSeconds}` };
  if (total > L.points.total) return { problem: `The points add up to ${total}; at most ${L.points.total}` };
  return { file: { schema: 1, title, tests, ...(files ? { files } : {}) }, warnings };
}

/** The words as one shell line: each word single-quoted, so the shell reads none of it. */
export function shellLine(words: readonly string[]): string {
  return words.map((w) => `'${w.replace(/'/g, `'\\''`)}'`).join(' ');
}

/** Text with CRLF made LF; `exact` compares after dropping trailing space and blank lines at the end. */
const norm = (s: string) => s.replace(/\r\n?/g, '\n');

/** The most time a pattern may take over one output, milliseconds. A longer one is stopped and the test fails. */
export const REGEX_MS = 1000;

/** Runs `new RegExp(p, 'm').test(text)` in a worker thread with a hard deadline, so a pattern that never ends can't freeze CodeWorks. */
export function regexTest(pattern: string, text: string, ms = REGEX_MS): Promise<'yes' | 'no' | 'slow' | 'bad'> {
  return new Promise((resolve) => {
    let done = false;
    const w = new Worker(
      "const { parentPort, workerData } = require('node:worker_threads'); let r; try { r = new RegExp(workerData.p, 'm').test(workerData.t) ? 'yes' : 'no'; } catch { r = 'bad'; } parentPort.postMessage(r);",
      { eval: true, workerData: { p: pattern, t: text }, resourceLimits: { maxOldGenerationSizeMb: 64 } },
    );
    const end = (r: 'yes' | 'no' | 'slow' | 'bad') => { if (done) return; done = true; clearTimeout(timer); void w.terminate(); resolve(r); };
    const timer = setTimeout(() => end('slow'), ms);
    w.on('message', (m) => end(m as 'yes' | 'no' | 'bad'));
    w.on('error', () => end('bad'));
    w.on('exit', () => end('bad'));
  });
}

/** Does the pattern use ^ or $ (not escaped, not inside a character class)? */
const anchored = (p: string) => /[\^$]/.test(p.replace(/\[(?:\\.|[^\]])*\]/g, '').replace(/\\./g, ''));

/**
 * The pieces of a long output a pattern is tried on, at most compareChars each: its start, then its end (where test runners print their
 * summary). A window never shows a cut piece of a line as a whole line: for a pattern with ^ or $ (the 'm' flag makes them match at
 * every line), the start window ends at its last line end and the end window begins after its first, and a window that holds no line
 * end at all (one huge line) is not used. A pattern without them is tried on the windows as they are cut.
 */
function windows(text: string, pattern: string): string[] {
  const C = L.compareChars;
  if (text.length <= C) return [text];
  let head = text.slice(0, C);
  let tail = text.slice(-C);
  if (anchored(pattern)) {
    if (text[C] !== '\n') { const nl = head.lastIndexOf('\n'); head = nl >= 0 ? head.slice(0, nl) : ''; }
    if (text[text.length - C - 1] !== '\n') { const nl = tail.indexOf('\n'); tail = nl >= 0 ? tail.slice(nl + 1) : ''; }
  }
  return [head, tail].filter((w) => w !== '');
}

/** Does the output match what the test expects? A pattern runs in a worker with a deadline, on the windows above, one at a time. */
export async function matches(test: Pick<GradingTest, 'match' | 'expect'>, output: string, truncated = false): Promise<{ ok: boolean; why: string }> {
  const exp = test.expect ?? '';
  const text = norm(output);
  if (test.match === 'exact') {
    if (truncated) return { ok: false, why: 'the output was longer than CodeWorks keeps, so it cannot be the exact text expected' };
    return norm(exp).replace(/\s+$/, '') === text.replace(/\s+$/, '') ? { ok: true, why: '' } : { ok: false, why: 'the output is not exactly the expected text' };
  }
  if (test.match === 'regex') {
    let r: Awaited<ReturnType<typeof regexTest>> = 'no';
    for (const w of windows(text, exp)) { r = await regexTest(exp, w); if (r !== 'no') break; }
    if (r === 'yes') return { ok: true, why: '' };
    if (r === 'slow') return { ok: false, why: 'the pattern took too long' };
    if (r === 'bad') return { ok: false, why: 'the pattern could not be used' };
    return { ok: false, why: 'the output does not match the expected pattern' };
  }
  return text.includes(norm(exp).replace(/\s+$/, '')) ? { ok: true, why: '' } : { ok: false, why: 'the expected text is not in the output' };
}
