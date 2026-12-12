import type { PlainCalls, PlainCallLine, PluginCost } from './types.js';

/**
 * Plain words for what a mod's check lists. Two pure parsers, no model and no commands:
 *
 * - `plainCalls(notes)` turns the `calls:` and `env reads:` / `env writes:` notes of `claude plugin validate` into short
 *   sentences, from a fixed table written from Claude Code's mods admin page. A call the table doesn't know is shown by its
 *   raw name with a note, never hidden and never guessed at.
 * - `parseCost(text)` reads `claude plugin details` (text only: it has no JSON form). It takes only labelled lines, and when
 *   anything it needs is missing it says so (`parsed: false`) instead of showing a number it isn't sure of.
 *
 * Text is cut before any pattern runs on it, and every pattern is anchored with bounded repeats.
 */

const NOTE_CAP = 20_000;
const NOTES_MAX = 200;
const ITEMS_MAX = 200;
/** All the note text read in one call, so an older mod's notes can be re-read on every look at its check. */
const TOTAL_CAP = 200_000;
const NAME_RE = /^\$\.[A-Za-z0-9_.]{1,60}$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,79}$/;

/** What each call means, in the words a student would use. */
const ASKS_FILES_READ = 'Can read files anywhere you can';
const REACH: Record<string, 'read' | 'write' | 'look' | 'process' | 'network' | 'envget' | 'envset' | 'mcp' | 'spend-model' | 'spend-prompt' | 'spend-session'> = {
  'fs.read': 'read', 'fs.write': 'write', 'fs.exists': 'look', 'fs.list': 'look', 'fs.stat': 'look',
  'process.run': 'process', 'process.spawn': 'process', 'http.fetch': 'network',
  'env.get': 'envget', 'settings.read': 'envget', 'env.set': 'envset', 'mcp.call': 'mcp',
  'model.complete': 'spend-model', 'prompt.submit': 'spend-prompt', 'session.send': 'spend-session',
};
/** Calls that only keep the mod's own house: no reach, no cost. */
const QUIET = /^(?:clock\.[a-z]+|command\.register|state\.[a-z]+|store\.[a-z]+|tool\.register|ui\.[A-Za-z]+|session\.(?:cwd|id|root|usage))$/;

/** Split "a, b (via c, d), e" at the commas outside brackets, without a pattern. */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0; let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; if (out.length >= ITEMS_MAX) return out; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
/** The text after `label` in a note, when the label starts the note or follows a space ("./register.js calls: ..."). */
function after(note: string, label: string): string | null {
  const at = note.indexOf(label);
  if (at < 0 || (at > 0 && note[at - 1] !== ' ')) return null;
  return note.slice(at + label.length).trim();
}

export function plainCalls(notes: readonly string[]): PlainCalls {
  const names = new Set<string>();
  const unknown = new Set<string>();
  const envReads = new Set<string>();
  const envWrites = new Set<string>();
  let found = false;
  let budget = TOTAL_CAP;
  for (const raw of (Array.isArray(notes) ? notes : []).slice(0, NOTES_MAX)) {
    if (typeof raw !== 'string' || budget <= 0) continue;
    const n = raw.slice(0, Math.min(NOTE_CAP, budget));
    budget -= n.length;
    const er = after(n, 'env reads:');
    const ew = after(n, 'env writes:');
    if (er !== null || ew !== null) {
      found = true;
      for (const [text, into] of [[er, envReads], [ew, envWrites]] as const) {
        if (text === null) continue;
        for (const it of splitTop(text)) {
          const v = it.split(' (')[0]?.trim() ?? '';
          if (v === 'nothing') continue;
          if (ENV_NAME_RE.test(v)) into.add(v); else if (it) unknown.add(`${into === envReads ? 'env reads' : 'env writes'}: ${it.slice(0, 60)}`);
        }
      }
      continue;
    }
    const c = after(n, 'calls:');
    if (c === null) {
      // No calls list in this note: any $.name in it is still shown (as one CodeWorks can't explain), never dropped.
      for (const w of n.split(/[\s,()]+/, 400)) if (NAME_RE.test(w)) unknown.add(w);
      continue;
    }
    found = true;
    for (const it of splitTop(c)) {
      const name = (it.split(/[\s(]/)[0] ?? '').slice(0, 80);
      if (NAME_RE.test(name)) names.add(name.slice(2)); else if (it) unknown.add(it.slice(0, 80));
    }
  }
  const lines: PlainCallLine[] = [];
  const has = (k: string) => [...names].some((x) => REACH[x] === k);
  const read = has('read'); const write = has('write');
  if (read && write) lines.push({ kind: 'reach', text: 'Can read and write files anywhere you can' });
  else if (read) lines.push({ kind: 'reach', text: ASKS_FILES_READ });
  else if (write) lines.push({ kind: 'reach', text: 'Can write files anywhere you can' });
  if (has('look')) lines.push({ kind: 'reach', text: 'Can look at which files and folders exist' });
  if (has('process')) lines.push({ kind: 'reach', text: 'Can start programs as you' });
  if (has('network')) lines.push({ kind: 'reach', text: 'Can make network requests' });
  if (has('envget') || envReads.size) lines.push({ kind: 'reach', text: `Can read environment variables and settings, which can hold keys${envReads.size ? ` (it names ${[...envReads].slice(0, 12).join(', ')})` : ''}` });
  if (has('envset') || envWrites.size) lines.push({ kind: 'reach', text: `Can set environment variables that every program Claude Code starts afterwards gets${envWrites.size ? ` (${[...envWrites].slice(0, 12).join(', ')})` : ''}` });
  if (has('mcp')) lines.push({ kind: 'reach', text: 'Can call tools on the connected MCP servers, under your permission rules' });
  if (has('spend-model')) lines.push({ kind: 'spends', text: 'Can use your Claude plan for its own questions' });
  if (has('spend-prompt')) lines.push({ kind: 'spends', text: 'Can send prompts as if you had typed them' });
  if (has('spend-session')) lines.push({ kind: 'spends', text: 'Can send messages that another session or helper reads' });
  const quiet = [...names].filter((x) => QUIET.test(x));
  if (quiet.length) {
    const any = (re: RegExp) => quiet.some((x) => re.test(x));
    const parts = [any(/^clock\./) && 'reads the clock', any(/^(?:state|store)\./) && 'saves its own settings', any(/^(?:ui|tool|command)\./) && 'draws on screen and adds its own commands', any(/^session\./) && 'asks which session it is in'].filter(Boolean);
    lines.push({ kind: 'quiet', text: `Also keeps house: ${parts.join(', ')}` });
  }
  for (const x of [...names].filter((x) => !(x in REACH) && !QUIET.test(x)).sort()) lines.push({ kind: 'unknown', text: `$.${x} (CodeWorks has no plain words for this yet)` });
  for (const x of [...unknown].sort()) lines.push({ kind: 'unknown', text: `${x} (CodeWorks has no plain words for this yet)` });
  return { found, lines };
}

/* ---------------- plugin details ---------------- */

const TEXT_CAP = 64 * 1024;
const LINE_CAP = 300;
const INVENTORY: Array<[RegExp, keyof NonNullable<PluginCost['inventory']>]> = [
  [/^ {0,6}Skills \((\d{1,4})\)/, 'skills'], [/^ {0,6}Agents \((\d{1,4})\)/, 'agents'], [/^ {0,6}Hooks \((\d{1,4})\)/, 'hooks'],
  [/^ {0,6}MCP servers \((\d{1,4})\)/, 'mcp'], [/^ {0,6}LSP servers \((\d{1,4})\)/, 'lsp'],
];
const NUM = '[0-9][0-9,.]{0,9}k?';
const ALWAYS_RE = new RegExp(`^ {0,6}Always-on: {0,8}(<\\s?)?~?\\s?(${NUM})\\s?tok\\b`);
const VERSION_RE = /^(\d{1,3}\.\d{1,3}\.\d{1,3}[0-9A-Za-z.+-]{0,20}) \(Claude Code\)\s*$/;
const COMPONENT_RE = new RegExp(`^ {1,6}([A-Za-z0-9][A-Za-z0-9._:-]{0,60}) {2,}((?:<\\s?)?~?${NUM}) {2,}((?:<\\s?)?~?${NUM})\\s*$`);

/** "30", "1,234", "1.2k" as a whole number of tokens; null when it isn't one. */
function tokens(t: string): number | null {
  const m = /^(\d{1,9}(?:\.\d{1,3})?)(k?)$/.exec(t.replace(/,/g, ''));
  if (!m) return null;
  const n = Math.round(Number(m[1]) * (m[2] ? 1000 : 1));
  return Number.isFinite(n) ? n : null;
}

const costWords = (n: number, q: PluginCost['qualifier']): { line: string; chip: string } => {
  if (n === 0) return {
    line: 'Nothing added to the conversation: it only runs in the background. That is not the same as free: it can still use your plan, see its calls below.',
    chip: 'adds nothing to the conversation',
  };
  const some = q === '<' ? `Under ${n}` : `About ${n}`;
  return { line: `${some} tokens added to every session. An estimate that counts names and descriptions only.`, chip: `${q === '<' ? 'under' : 'about'} ${n} tokens a session` };
};

export function notAvailable(why: string, claudeVersion: string | null = null): PluginCost {
  return { parsed: false, alwaysOn: null, qualifier: '~', inventory: null, components: [], claudeVersion, line: `Cost not available: ${why}`, chip: 'cost not available', why };
}

/**
 * The lines of a section: after its exact heading (not indented) up to the next blank line. A plugin's own description is
 * indented text near the top and can print anything, including a fake "Always-on:" line or a fake heading: so a figure counts
 * only inside its section, and a heading that shows up twice makes the whole answer "not available".
 */
function section(lines: string[], heading: RegExp): string[] | 'twice' | null {
  const at: number[] = [];
  lines.forEach((l, i) => { if (heading.test(l)) at.push(i); });
  if (at.length === 0) return null;
  if (at.length > 1) return 'twice';
  const out: string[] = [];
  for (let i = at[0]! + 1; i < lines.length && lines[i]!.trim() !== ''; i++) out.push(lines[i]!);
  return out;
}

/** The text of `claude plugin details` (optionally led by the `claude --version` line), or "cost not available". */
export function parseCost(text: string): PluginCost {
  const lines = String(text ?? '').slice(0, TEXT_CAP).split('\n').map((l) => l.replace(/\r$/, '').slice(0, LINE_CAP));
  const version = lines.slice(0, 2).map((l) => VERSION_RE.exec(l)).find(Boolean)?.[1] ?? null;
  const sorry = (why: string) => notAvailable(why, version);
  const costSec = section(lines, /^Projected token cost\s*$/);
  if (costSec === 'twice') return sorry("Claude Code's answer had the cost heading twice, so CodeWorks can't tell which is real.");
  if (!costSec) return sorry("Claude Code's answer didn't have the figure CodeWorks looks for (its layout may have changed).");
  const found = costSec.map((l) => ALWAYS_RE.exec(l)).filter((m): m is RegExpExecArray => !!m);
  if (found.length !== 1) return sorry(found.length > 1 ? "Claude Code's answer had more than one always-on figure." : "Claude Code's answer didn't have the figure CodeWorks looks for (its layout may have changed).");
  const n = tokens(found[0]![2]!);
  if (n === null) return sorry("Claude Code's always-on figure couldn't be read.");
  const q: PluginCost['qualifier'] = found[0]![1] ? '<' : '~';

  const invSec = section(lines, /^Component inventory\s*$/);
  let inventory: PluginCost['inventory'] = null;
  if (Array.isArray(invSec)) {
    const inv: Record<string, number> = {};
    for (const l of invSec) for (const [re, k] of INVENTORY) { const m = re.exec(l); if (m && !(k in inv)) inv[k] = Number(m[1]); }
    if (['skills', 'agents', 'hooks', 'mcp', 'lsp'].every((k) => k in inv)) inventory = { skills: inv.skills!, agents: inv.agents!, hooks: inv.hooks!, mcp: inv.mcp!, lsp: inv.lsp! };
  }
  const components: PluginCost['components'] = [];
  const tab = section(lines, /^Per-component\b.{0,40}$/);
  if (Array.isArray(tab)) {
    for (const l of tab) {
      if (components.length >= 100) break;
      const m = COMPONENT_RE.exec(l);
      if (m && m[1] !== 'component') components.push({ name: m[1]!, alwaysOn: m[2]!.replace(/\s/g, ''), onInvoke: m[3]!.replace(/\s/g, '') });
    }
  }
  return { parsed: true, alwaysOn: n, qualifier: q, inventory, components, claudeVersion: version, ...costWords(n, q) };
}
