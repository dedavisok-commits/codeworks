import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from '../../config.js';
import { looksSecret } from '../../lib/secretish.js';
import { offLimitsNames } from '../../services/mods/review.js';

/**
 * The Learning dial's plugin folder (mods/codeworks-learning) and the check it passes at every launch. It ships with CodeWorks
 * and holds only the Coach output style, which is plain advice text: no hooks, skills, commands, servers or settings. The
 * rules that are enforced (which files Coach and Off refuse to edit) are the bridge mod's part, not this folder. If the check
 * fails the session starts without the style (the prompt note and the refusals still hold) and says why on its timeline.
 */
export const LEARNING_DIR = path.join(REPO_ROOT, 'mods', 'codeworks-learning');
export const LEARNING_PLUGIN = 'codeworks-learning';
const MAX_FILE = 8 * 1024;
const PLUGIN_KEYS = new Set(['name', 'version', 'description']);
const FRONT_KEYS = new Set(['name', 'description', 'keep-coding-instructions']);
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/;
const BANNED: Array<[RegExp, string]> = [
  [/!`|```!/, 'a command that runs when it loads'],
  [/\bhooks?\b|allowed-tools|permission[-_ ]?mode|disableAllHooks/i, 'a hook or permission setting'],
  [/\.claude\/|settings(?:\.local)?\.json|\.mcp\.json|\.ssh|id_rsa|credentials/i, 'a settings, key or private file'],
  [/\b(?:https?|ftp|wss?):\/\//i, 'a web address'],
];

function stat(p: string): fs.Stats | null { try { return fs.lstatSync(p); } catch { return null; } }

/** Problems with the plugin folder at `dir`; empty when every rule holds. Pure reading. */
export function learningProblems(dir: string = LEARNING_DIR, offLimits: string[] = offLimitsNames()): string[] {
  const problems: string[] = [];
  const top = stat(dir);
  if (!top || !top.isDirectory()) return ['the learning folder is missing'];
  let names: string[];
  try { names = fs.readdirSync(dir).sort(); } catch { return ['the learning folder cannot be listed']; }
  if (names.some((n) => n !== '.claude-plugin' && n !== 'output-styles')) problems.push('the folder holds something besides .claude-plugin and output-styles');
  const manifest = path.join(dir, '.claude-plugin', 'plugin.json');
  const ms = stat(manifest);
  if (!ms || !ms.isFile() || ms.size > MAX_FILE) problems.push('plugin.json is missing or too big');
  else {
    try {
      const j = JSON.parse(fs.readFileSync(manifest, 'utf8')) as unknown;
      if (!j || typeof j !== 'object' || Array.isArray(j)) problems.push('plugin.json is not an object');
      else {
        if (Object.keys(j).some((k) => !PLUGIN_KEYS.has(k))) problems.push('plugin.json has a key other than a name, version and description');
        if ((j as { name?: unknown }).name !== LEARNING_PLUGIN) problems.push(`plugin.json's name is not "${LEARNING_PLUGIN}"`);
      }
    } catch { problems.push('plugin.json is not valid JSON'); }
  }
  const styles = path.join(dir, 'output-styles');
  const ss = stat(styles);
  if (!ss || !ss.isDirectory()) { problems.push('there is no output-styles folder'); return problems; }
  let files: string[] = [];
  try { files = fs.readdirSync(styles).sort(); } catch { problems.push('output-styles cannot be listed'); }
  if (files.length !== 1 || files[0] !== 'coach.md') problems.push('output-styles holds something besides coach.md');
  const f = path.join(styles, 'coach.md');
  const fs1 = stat(f);
  if (!fs1 || !fs1.isFile() || fs1.size > MAX_FILE) { problems.push('coach.md is missing, not a plain file or too big'); return problems; }
  let text: string;
  try { text = fs.readFileSync(f, 'utf8'); } catch { problems.push('coach.md cannot be read'); return problems; }
  if (CONTROL_RE.test(text)) problems.push('coach.md has control or direction-changing characters');
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const end = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
  if (end < 0) problems.push('coach.md does not start with a --- front matter block');
  else {
    for (const l of lines.slice(1, end)) {
      if (!l.trim()) continue;
      const k = l.split(':')[0].trim();
      if (!FRONT_KEYS.has(k)) problems.push('coach.md has a front matter key that is not allowed');
    }
  }
  for (const [re, why] of BANNED) if (re.test(text)) problems.push(`coach.md names ${why}`);
  const lower = text.toLowerCase();
  if (offLimits.some((o) => o && lower.includes(o))) problems.push('coach.md names a place that is off limits');
  if (looksSecret(text)) problems.push('coach.md has text that looks like a secret');
  return problems;
}
