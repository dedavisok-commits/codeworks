#!/usr/bin/env node
// @ts-check
/**
 * The CodeWorks rule guard: a Claude Code "PreToolUse" hook that reads a file of rules written as plain data (the Rules & memory
 * window's "Make this a guard") and refuses a tool call that matches an enforced rule by exiting with code 2. It is a net against
 * slips, NOT a wall: it reads the names in a call (the words of a shell command, the path of a file) and nothing else, so a script
 * file, a command built from variables, a program it does not know or another way to the same end gets past it.
 *
 * Rules are data, never code: kind 'command-words' (the call is a shell command; a rule's patterns are phrases of words, each word
 * may hold * for any characters, and a command matches when one of its simple commands holds every word of a phrase), 'path-glob'
 * (the call edits or reads a file; patterns are paths where * is any characters within a name and ** anything), or 'ask' (the same
 * words or paths, but the reason it gives says to ask the owner first). A rule covers one project (the call's cwd is inside it) or
 * every project ('*'). Its mode is 'off', 'dry' (reports what it would have refused, lets the call through) or 'enforce'.
 *
 * It fails open on purpose: if anything goes wrong (no rules file, bad JSON, a command it cannot read) it exits 0 and the call runs.
 * A refusing rule exits 2 with the reason on standard error; an 'ask' rule exits 0 and prints Claude Code's permission decision "ask",
 * so Claude Code asks the owner. A circuit breaker drops an enforced rule to report-only when one session has had it refuse 20 calls in
 * one minute. What it records for a hit is the rule's id, the time, the first characters of the session id and whether it refused: never
 * the command or the path.
 *
 * Arguments: --rules <file> --hits <file>. Used by the test runs only: --only <id> (treat that rule as enforced, ignore the rest)
 * and --no-hits. With no --rules argument the copy also refuses one built-in test call (a shell command holding the word below),
 * which the installer uses to check that the copy loads and refuses; with rules given the word means nothing.
 */
import { parse, base } from './kit/bashWords.mjs';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { Buffer } from 'node:buffer';

const SELFTEST_WORD = 'codeworks-rule-guard-selftest';
const BREAKER_COUNT = 20;
const BREAKER_MS = 60_000;
const MAX_RULES_FILE = 256 * 1024;
const MAX_COMMAND = 200_000;
const MAX_HITS_FILE = 2 * 1024 * 1024;
/** The most work (text length times pattern length, summed) one call may cost before the guard gives up and lets it through. */
const WORK_BUDGET = 4_000_000;
const PATTERN_OK = /^[A-Za-z0-9_./:@%+=,~* -]{1,200}$/;

const argv = process.argv.slice(2);
const opt = (/** @type {string} */ n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const rulesFile = opt('--rules');
const hitsFile = argv.includes('--no-hits') ? undefined : opt('--hits');
const only = opt('--only');
const rulesDir = rulesFile ? path.dirname(path.resolve(rulesFile)) : '';

let work = WORK_BUDGET;
class OutOfWork extends Error {}

/** A glob as tokens: a literal character, or a star ('any' crosses / and matches anything; 'seg' stops at /). A run of stars is one star. */
function globTokens(/** @type {string} */ g, /** @type {boolean} */ pathLike) {
  /** @type {Array<string | { star: 'any' | 'seg' }>} */
  const out = [];
  for (let i = 0; i < g.length && i < 200;) {
    if (g[i] === '*') {
      let j = i;
      while (g[j] === '*') j++;
      const kind = !pathLike || j - i > 1 ? 'any' : 'seg';
      const last = out[out.length - 1];
      if (last && typeof last !== 'string') { if (kind === 'any') last.star = 'any'; } else out.push({ star: kind });
      i = j;
    } else { out.push(g[i]); i++; }
  }
  return out;
}

/**
 * Whether `text` fits the glob, in time proportional to (length of text) x (length of glob), never more: one row of a table at a time,
 * no backtracking. The total work of one call is capped (WORK_BUDGET); past it the guard gives up and lets the call through.
 */
function wild(/** @type {string} */ g, /** @type {string} */ text, /** @type {boolean} */ pathLike) {
  if (!g.includes('*')) return g === text;
  const t = globTokens(g, pathLike);
  const lit = t.filter((x) => typeof x === 'string').length;
  if (text.length < lit) return false;
  work -= (text.length + 1) * (t.length + 1);
  if (work < 0) throw new OutOfWork();
  // row[j]: the first i characters of text fit the first j tokens
  let row = new Array(t.length + 1).fill(false);
  row[0] = true;
  for (let j = 1; j <= t.length; j++) { const k = t[j - 1]; row[j] = typeof k !== 'string' && row[j - 1]; }
  for (let i = 1; i <= text.length; i++) {
    const c = text[i - 1];
    const next = new Array(t.length + 1).fill(false);
    for (let j = 1; j <= t.length; j++) {
      const k = t[j - 1];
      if (typeof k === 'string') next[j] = row[j - 1] && k === c;
      else next[j] = next[j - 1] || (row[j] && (k.star === 'any' || c !== '/'));
    }
    row = next;
  }
  return row[t.length];
}

/** Every simple command in a parsed command line, those inside $(...) and `...` too. */
function allCommands(/** @type {any[]} */ cmds, /** @type {any[]} */ out = [], depth = 0) {
  if (depth > 40) return out;
  for (const c of cmds ?? []) {
    out.push(c);
    for (const w of c.words ?? []) for (const sub of w.subs ?? []) allCommands(sub, out, depth + 1);
    for (const sub of c.subs ?? []) allCommands(sub, out, depth + 1);
  }
  return out;
}

function commandMatches(/** @type {string} */ command, /** @type {string[]} */ patterns) {
  if (command.length > MAX_COMMAND) return false;
  let cmds;
  try { cmds = allCommands(parse(command)); } catch { return false; }
  const stars = (/** @type {string} */ p) => p.split('*').length;
  const phrases = patterns.slice().sort((a, b) => stars(a) - stars(b)).map((p) => p.split(' ').filter(Boolean));
  for (const c of cmds) {
    const words = (c.words ?? []).map((/** @type {any} */ w, /** @type {number} */ i) => (i === 0 ? base(w.text) : w.text));
    if (!words.length) continue;
    for (const ph of phrases) if (ph.length && ph.every((g) => words.some((/** @type {string} */ w) => wild(g, w, false)))) return true;
  }
  return false;
}

function pathMatches(/** @type {string} */ cwd, /** @type {string} */ project, /** @type {any} */ input, /** @type {string[]} */ patterns) {
  const raw = [input?.file_path, input?.notebook_path, input?.path].find((x) => typeof x === 'string' && x);
  if (!raw || raw.length > 1000) return false;
  const abs = path.resolve(cwd || '/', raw);
  // Never the guard's own files, so no rule can lock the owner out of changing or removing a guard: the rules folder and Claude Code's settings.
  if (rulesDir && (abs === rulesDir || abs.startsWith(`${rulesDir}${path.sep}`))) return false;
  if (/^settings(\.local)?\.json$/.test(path.basename(abs)) && /^\.claude/.test(path.basename(path.dirname(abs)))) return false;
  const rels = [abs];
  const root = project && project !== '*' ? project : cwd;
  if (root) { const r = path.relative(root, abs); if (r && !r.startsWith('..')) rels.push(r); }
  rels.push(path.basename(abs));
  return patterns.slice().sort((a, b) => a.split('*').length - b.split('*').length).some((p) => rels.some((x) => wild(p, x, true)));
}

const inside = (/** @type {string} */ root, /** @type {string} */ dir) => { const r = path.relative(root, dir); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

function recentRefusals(/** @type {string} */ id, /** @type {string} */ session, /** @type {number} */ now) {
  if (!hitsFile) return 0;
  try {
    const st = fs.statSync(hitsFile);
    const fd = fs.openSync(hitsFile, 'r');
    try {
      const len = Math.min(st.size, 64 * 1024);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, st.size - len);
      let n = 0;
      for (const l of buf.toString('utf8').split('\n')) {
        try { const h = JSON.parse(l); if (h.id === id && h.session === session && h.blocked && now - h.at < BREAKER_MS) n++; } catch { /* a cut first line */ }
      }
      return n;
    } finally { fs.closeSync(fd); }
  } catch { return 0; }
}

function record(/** @type {any} */ h) {
  if (!hitsFile) return;
  try {
    try { if (fs.statSync(hitsFile).size > MAX_HITS_FILE) fs.renameSync(hitsFile, `${hitsFile}.1`); } catch { /* none yet */ }
    const fd = fs.openSync(hitsFile, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeSync(fd, `${JSON.stringify(h)}\n`); } finally { fs.closeSync(fd); }
  } catch { /* a guard that can't note a hit still guards */ }
}

function main(/** @type {string} */ raw) {
  /** @type {any} */ let call;
  // The whole input is parsed: a cut-off input would not parse and the call would go through.
  try { call = JSON.parse(raw); } catch { return 0; }
  const tool = String(call?.tool_name ?? '');
  const input = call?.tool_input ?? {};
  const cwd = typeof call?.cwd === 'string' ? call.cwd : '';
  const command = typeof input?.command === 'string' ? input.command : '';
  const session = typeof call?.session_id === 'string' ? call.session_id.slice(0, 12) : '';
  if (!rulesFile && (tool === 'Bash' || tool === 'Monitor') && command.includes(SELFTEST_WORD)) {
    process.stderr.write('Rule guard self-test: refused on purpose.\n');
    return 2;
  }
  if (!rulesFile) return 0;
  /** @type {any} */ let data;
  try {
    if (fs.statSync(rulesFile).size > MAX_RULES_FILE) return 0;
    data = JSON.parse(fs.readFileSync(rulesFile, 'utf8'));
  } catch { return 0; }
  if (!data || data.version !== 1 || !Array.isArray(data.rules)) return 0;
  const now = Date.now();
  let refuse = null;
  for (const r of data.rules.slice(0, 200)) {
    if (!r || typeof r.id !== 'string' || !Array.isArray(r.tools) || !Array.isArray(r.patterns)) continue;
    if (only !== undefined ? r.id !== only : (r.mode !== 'dry' && r.mode !== 'enforce')) continue;
    if (!r.tools.includes(tool)) continue;
    if (r.project && r.project !== '*' && !(cwd && inside(r.project, cwd))) continue;
    // The patterns are checked again here: whatever wrote the file, a pattern with anything but words and * is not used.
    const patterns = r.patterns.filter((/** @type {any} */ p) => typeof p === 'string' && PATTERN_OK.test(p) && p.replace(/\*/g, '').trim().length >= 2).slice(0, 20);
    if (!patterns.length) continue;
    // Each rule has a work budget of its own: a rule that costs too much to check is given up on (the call is not held by it), but it never
    // spoils a refusal another rule already made, and the star-free patterns are tried first, which cost nothing.
    work = WORK_BUDGET;
    /** @type {boolean} */ let hit;
    try {
      hit = r.kind === 'path-glob' || (r.kind === 'ask' && r.askOn === 'path')
        ? pathMatches(cwd, r.project, input, patterns)
        : (tool === 'Bash' || tool === 'Monitor') && commandMatches(command, patterns);
    } catch (e) { if (!(e instanceof OutOfWork)) throw e; continue; }
    if (!hit) continue;
    const enforced = only !== undefined || r.mode === 'enforce';
    // The breaker: an enforced rule that has refused many calls in a minute only reports from then on.
    const tripped = enforced && only === undefined && recentRefusals(r.id, session, now) >= BREAKER_COUNT;
    const blocked = enforced && !tripped;
    record({ id: r.id, at: now, mode: r.mode, blocked, session, ...(tripped ? { breaker: true } : {}) });
    if (blocked && !refuse) refuse = r;
  }
  if (refuse) {
    const why = String(refuse.text ?? '').replace(/\s+/g, ' ').slice(0, 200);
    if (refuse.kind === 'ask') {
      // Claude Code's own way to ask the owner: the call waits for their answer (exit 0 with a permission decision, not a refusal).
      process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: `Rule guard: a rule in this project's CLAUDE.md that the owner made a guard says ask first: "${why}"` } })}\n`);
      return 0;
    }
    process.stderr.write(`Rule guard: refused by a rule in this project's CLAUDE.md that the owner made a guard: "${why}". This guard reads names only; if the owner agrees, they can change or remove it in Rules & memory.\n`);
    return 2;
  }
  return 0;
}

// Standard input is read as a stream (a big input arrives in pieces, and reading the descriptor directly can fail on a pipe that is not
// ready yet); an input too big to hold, or any failure, lets the call through.
const MAX_INPUT_BYTES = 256 * 1024 * 1024;
/** @type {Buffer[]} */ const chunks = [];
let size = 0;
process.stdin.on('data', (/** @type {Buffer} */ c) => { size += c.length; if (size <= MAX_INPUT_BYTES) chunks.push(c); });
process.stdin.on('error', () => process.exit(0));
process.stdin.on('end', () => {
  let code = 0;
  if (size <= MAX_INPUT_BYTES) { try { code = main(Buffer.concat(chunks).toString('utf8')); } catch { code = 0; } }
  process.exit(code);
});
