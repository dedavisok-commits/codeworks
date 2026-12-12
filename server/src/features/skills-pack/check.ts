import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from '../../config.js';
import { looksSecret } from '../../lib/secretish.js';
import { offLimitsNames } from '../../services/mods/review.js';

/**
 * The skills pack's folder and the check it must pass before any session gets it. The pack is plain Markdown that Claude reads
 * when a person types a skill's name, so what it may hold is cut down hard: the check runs at every launch and refuses the
 * whole pack (the session then starts without it, and the timeline says why) if anything is out of shape. Pure reading; it
 * never runs or writes anything.
 */
export const PACK_DIR = path.join(REPO_ROOT, 'mods', 'codeworks-skills');
/** The plugin's name: its skills are typed /cw:<skill>. */
export const PACK_NAME = 'cw';

/** The only front matter keys a skill may have. `allowed-tools`, `hooks`, `model`, `context`, `agent` and the like change what
 *  a session may do, so none is allowed. */
const FRONT_KEYS = new Set(['name', 'description', 'disable-model-invocation', 'argument-hint']);
/** plugin.json's keys: a name and words, never `hooks`, `mcpServers`, `commands`, `agents`, `settings` and so on. */
const PLUGIN_KEYS = new Set(['name', 'version', 'description']);
const MAX_SKILLS = 16;
const MAX_FILE = 8 * 1024;
const MAX_DESCRIPTION = 300;
const NAME_RE = /^[a-z][a-z0-9-]{1,39}$/;

/** What a skill may not say. Each pattern runs on text of at most MAX_FILE and has no nested repeat. */
const BANNED: Array<[RegExp, string]> = [
  [/!`|```!/, 'a command that runs when the skill loads (a ! then a backtick)'],
  [/\$\{?CLAUDE_|\$\{?CODEWORKS_/i, 'a Claude Code or CodeWorks variable'],
  [/allowed-tools|allowedTools|disableAllHooks|dangerously|bypassPermissions|permission[-_ ]?mode/i, 'a permission or safety setting'],
  [/\bhooks?\b/i, 'a hook'],
  [/\.claude\/|\.claude2|settings(?:\.local)?\.json|\.mcp\.json|CLAUDE\.local\.md|\.ssh|\.gnupg|id_rsa|id_ed25519|rclone|credentials/i, 'a settings, key or private file'],
  [/\bsudo\b|\bchmod\b|\bchown\b|\bgit\s+push\b|\bgit\s+reset\s+--hard\b|--no-verify|\brm\s+-[a-z]*r/i, 'a risky command'],
  [/\b(?:curl|wget)\b[^\n]{0,200}\|\s*(?:ba|z)?sh\b/i, 'code fetched and run'],
  [/\b(?:npm|pip|pip3|apt|apt-get|brew|cargo|gem)\s+(?:install|add)\b/i, 'an install'],
];
/** An address is allowed only when it is this computer's own, for the Preview check. */
const URL_RE = /\b(?:https?|ftp|wss?):\/\/[^\s'"`)<>]*/gi;
const LOCAL_URL_RE = /^http:\/\/127\.0\.0\.1[:/]/i;

export interface PackSkill { name: string; description: string; argumentHint: string | null; file: string }
export interface PackRead { dir: string; skills: PackSkill[]; problems: string[] }

/** The front matter and body of a SKILL.md, or null when it does not start with a `---` block. Linear: a split on lines. */
export function splitSkill(text: string): { front: Record<string, string>; body: string; badLines: string[] } | null {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines[0] !== '---') return null;
  const end = lines.indexOf('---', 1);
  if (end < 0) return null;
  const front: Record<string, string> = Object.create(null) as Record<string, string>;
  const badLines: string[] = [];
  for (const l of lines.slice(1, end)) {
    if (!l.trim()) continue;
    const i = l.indexOf(':');
    if (i < 1 || /^\s/.test(l)) { badLines.push(l.slice(0, 60)); continue; }
    front[l.slice(0, i).trim()] = l.slice(i + 1).trim();
  }
  return { front, body: lines.slice(end + 1).join('\n'), badLines };
}

function safeStat(p: string): fs.Stats | null { try { return fs.lstatSync(p); } catch { return null; } }

/** What a plugin folder is held to besides the skills rules: its name, and whether each skill may hold a `reference` folder of
 *  plain Markdown files (the CodeWorks Guide skill, generated from Help). */
export interface PackOptions { name?: string; reference?: boolean }

const MAX_REF_FILES = 200;
const MAX_REF_FILE = 256 * 1024;
const MAX_REF_TOTAL = 4 * 1024 * 1024;
/**
 * Well-known key shapes, for the reference files only. Help's prose is about passwords, keys and tokens all the way through, so
 * the general secret check (lib/secretish.ts looksSecret, used on skill text above) would refuse it: it did refuse 18 of 94
 * files. These are the formats a real key has: a private key block, an API key with a vendor prefix, a cloud access key, a
 * signed token. Each pattern has one bounded repeat and runs on a file of at most MAX_REF_FILE.
 */
const KEY_SHAPES: RegExp[] = [
  /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}/,
  /\bxox[abprs]-[0-9A-Za-z-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/,
];
const REF_NAME_RE = /^[a-z0-9][a-z0-9-]{0,60}\.md$/;
/** Control characters (tab, new line and carriage return are fine) and the characters that change the direction of text. */
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;

/**
 * A skill's `reference` folder: plain Markdown files by a plain name, no links, within the size limits. It is data that Claude
 * reads when asked, not instructions that run, so the skill-text rules (BANNED, addresses) do not apply to it; what is checked
 * is its shape, characters, and that it names no off-limits place. Messages never repeat what they refuse.
 */
function referenceProblems(folder: string, where: string, offLimits: string[], problems: string[], budget: { files: number; bytes: number }): void {
  const ref = path.join(folder, 'reference');
  const st = safeStat(ref);
  if (!st || !st.isDirectory()) { problems.push(`${where}: no reference folder`); return; }
  let names: string[];
  try { names = fs.readdirSync(ref).sort(); } catch { problems.push(`${where}: the reference folder cannot be listed`); return; }
  budget.files += names.length;
  if (budget.files > MAX_REF_FILES) { problems.push(`${where}: more than ${MAX_REF_FILES} reference files in the plugin`); return; }
  if (!names.length) problems.push(`${where}: the reference folder is empty`);
  let bad = 0;
  for (const n of names) {
    const f = path.join(ref, n);
    const fst = safeStat(f);
    if (!REF_NAME_RE.test(n) || !fst || !fst.isFile() || fst.size > MAX_REF_FILE) { bad++; continue; }
    budget.bytes += fst.size;
    if (budget.bytes > MAX_REF_TOTAL) { problems.push(`${where}: the reference files are over ${MAX_REF_TOTAL} bytes together in the plugin`); return; }
    let text: string;
    try { text = fs.readFileSync(f, 'utf8'); } catch { bad++; continue; }
    if (CONTROL_RE.test(text)) { problems.push(`${where}: a reference file has control or direction-changing characters`); continue; }
    const lower = text.toLowerCase();
    if (offLimits.some((o) => o && lower.includes(o))) problems.push(`${where}: a reference file names a place that is off limits`);
    if (KEY_SHAPES.some((re) => re.test(text))) problems.push(`${where}: a reference file has a key in a well-known key format`);
  }
  if (bad) problems.push(`${where}: ${bad} reference file(s) are not plain Markdown files by a plain name within the size limit`);
}

/** Reads and checks the pack at `dir`. `problems` is empty when every rule holds. */
export function readPack(dir: string = PACK_DIR, offLimits: string[] = offLimitsNames(), opts: PackOptions = {}): PackRead {
  const packName = opts.name ?? PACK_NAME;
  // the reference limits count for the whole plugin, not for each skill
  const refBudget = { files: 0, bytes: 0 };
  const problems: string[] = [];
  const skills: PackSkill[] = [];
  const out = (): PackRead => ({ dir, skills, problems });
  const top = safeStat(dir);
  if (!top || !top.isDirectory()) { problems.push('the skills folder is missing'); return out(); }

  // plugin.json, in a plain .claude-plugin folder (lstat on the file alone would follow a link in the folder above it)
  const pluginDir = path.join(dir, '.claude-plugin');
  const pst = safeStat(pluginDir);
  const manifest = path.join(pluginDir, 'plugin.json');
  const mst = safeStat(manifest);
  if (pst && !pst.isDirectory()) problems.push('.claude-plugin is not a plain folder');
  else if (!mst || !mst.isFile() || mst.size > MAX_FILE) problems.push('.claude-plugin/plugin.json is missing or too big');
  else {
    try {
      const j = JSON.parse(fs.readFileSync(manifest, 'utf8')) as unknown;
      if (!j || typeof j !== 'object' || Array.isArray(j)) problems.push('plugin.json is not an object');
      else {
        if (Object.keys(j).some((k) => !PLUGIN_KEYS.has(k))) problems.push('plugin.json has a key other than a name, version and description');
        if ((j as { name?: unknown }).name !== packName) problems.push(`plugin.json's name is not "${packName}"`);
      }
    } catch { problems.push('plugin.json is not valid JSON'); }
  }

  // Nothing else may sit at the top or beside the skills: no hooks, agents, commands, servers or settings.
  let topNames: string[] = [];
  try { topNames = fs.readdirSync(dir).sort(); } catch { problems.push('the skills folder cannot be listed'); }
  if (topNames.some((n) => n !== '.claude-plugin' && n !== 'skills')) problems.push('the skills pack holds something besides .claude-plugin and skills');
  if (pst?.isDirectory()) try {
    const inside = fs.readdirSync(pluginDir);
    if (inside.some((n) => n !== 'plugin.json')) problems.push('.claude-plugin holds something besides plugin.json');
  } catch { /* the manifest problem above says it */ }

  const skillsDir = path.join(dir, 'skills');
  const sst = safeStat(skillsDir);
  if (!sst || !sst.isDirectory()) { problems.push('the skills folder holds no skills folder'); return out(); }
  let names: string[] = [];
  try { names = fs.readdirSync(skillsDir).sort(); } catch { problems.push('the skills cannot be listed'); }
  if (names.length > MAX_SKILLS) problems.push(`more than ${MAX_SKILLS} skills`);
  if (!names.length) problems.push('no skills');
  for (const [at, name] of names.slice(0, MAX_SKILLS).entries()) {
    // A folder name that is not a valid skill name is never repeated: it is named by its place in the list.
    const where = NAME_RE.test(name) ? `skills/${name}` : `skills/(folder ${at + 1})`;
    const folder = path.join(skillsDir, name);
    const fst = safeStat(folder);
    if (!NAME_RE.test(name)) { problems.push(`${where}: a skill's folder is lower-case letters, digits and hyphens`); continue; }
    if (!fst || !fst.isDirectory()) { problems.push(`${where}: not a plain folder`); continue; }
    let inner: string[];
    try { inner = fs.readdirSync(folder); } catch { problems.push(`${where}: cannot be listed`); continue; }
    if (inner.some((n) => n !== 'SKILL.md' && !(opts.reference && n === 'reference'))) problems.push(`${where}: only SKILL.md belongs in a skill`);
    if (opts.reference) referenceProblems(folder, where, offLimits, problems, refBudget);
    const file = path.join(folder, 'SKILL.md');
    const st = safeStat(file);
    if (!st || !st.isFile()) { problems.push(`${where}: SKILL.md is missing or not a plain file`); continue; }
    if (st.size > MAX_FILE) { problems.push(`${where}: SKILL.md is over ${MAX_FILE} bytes`); continue; }
    let text: string;
    try { text = fs.readFileSync(file, 'utf8'); } catch { problems.push(`${where}: SKILL.md cannot be read`); continue; }
    if (text.length > MAX_FILE) { problems.push(`${where}: SKILL.md is over ${MAX_FILE} characters`); continue; }
    if (CONTROL_RE.test(text)) { problems.push(`${where}: SKILL.md has control or direction-changing characters`); continue; }
    const parts = splitSkill(text);
    if (!parts) { problems.push(`${where}: SKILL.md does not start with a --- front matter block`); continue; }
    if (parts.badLines.length) problems.push(`${where}: ${parts.badLines.length} front matter line(s) are not a plain "key: value"`);
    const extraKeys = Object.keys(parts.front).filter((k) => !FRONT_KEYS.has(k)).length;
    if (extraKeys) problems.push(`${where}: ${extraKeys} front matter key(s) are not allowed (only name, description, disable-model-invocation and argument-hint)`);
    if (parts.front.name !== name) problems.push(`${where}: front matter name is not "${name}"`);
    if (parts.front['disable-model-invocation'] !== 'true') problems.push(`${where}: disable-model-invocation must be true (a skill runs only when typed)`);
    const description = parts.front.description ?? '';
    if (!description) problems.push(`${where}: no description`);
    else if (description.length > MAX_DESCRIPTION) problems.push(`${where}: description is over ${MAX_DESCRIPTION} characters`);
    for (const [re, why] of BANNED) if (re.test(text)) problems.push(`${where}: names ${why}`);
    for (const m of text.match(URL_RE) ?? []) if (!LOCAL_URL_RE.test(m)) { problems.push(`${where}: an address other than this computer's own`); break; }
    const lower = text.toLowerCase();
    for (const n of offLimits) if (n && lower.includes(n)) problems.push(`${where}: names a place that is off limits`);
    if (looksSecret(text)) problems.push(`${where}: has text that looks like a secret`);
    skills.push({ name, description, argumentHint: parts.front['argument-hint'] ?? null, file });
  }
  return out();
}
