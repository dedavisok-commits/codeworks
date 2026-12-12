import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redactThenCut } from '../../lib/redactCut.js';
import { SECOND } from '../../services/accounts.js';
import { MAIN_CLAUDE_MD, readRuleFile, type ClaudeMdState } from '../../services/newProject.js';
import { importsOf, readUnder, splitLines } from '../rule-budget/budget.js';

/**
 * Rules-file compatibility (first half): shows the project's AGENTS.md (the shared instructions file many coding tools read)
 * read only, and says which file Claude Code will really load. By Claude Code's memory documentation (not tested in a running
 * session): it reads AGENTS.md itself (version 2.1.277 or later) only when no CLAUDE.md, .claude/CLAUDE.md or CLAUDE.local.md exists
 * in the working folder or any folder above it; with one, it reads CLAUDE.md only, unless CLAUDE.md imports `@AGENTS.md`. The
 * answer never promises what a given session did. Nothing here writes.
 */

const CLAUDE_NAMES: Array<string[]> = [['CLAUDE.md'], ['.claude', 'CLAUDE.md'], ['CLAUDE.local.md']];
const SETTINGS_KEY = 'cc-plugin-agents-md@builtin';

export type AgentsState = ClaudeMdState | 'same-file';
export interface CompatReport {
  project: string;
  agents: { state: AgentsState; text: string | null; bytes: number; error?: string };
  claudeMd: { state: ClaudeMdState };
  /** The project's root CLAUDE.md has an `@AGENTS.md` line. */
  imports: boolean;
  /** CLAUDE.md / .claude/CLAUDE.md / CLAUDE.local.md files found in the project and the folders above it (their places). */
  claudeFiles: string[];
  /** What Claude reads, by default, in plain words. */
  loads: { reads: 'AGENTS.md' | 'CLAUDE.md' | 'both' | 'neither'; line: string };
  /** Saving a new CLAUDE.md here would hide the AGENTS.md that is read now. */
  trap: boolean;
  /** ~/.claude/settings.json holds an entry for the AGENTS.md loader (its value is not interpreted). */
  settingPresent: boolean;
}

/**
 * The folders Claude Code keeps its own settings and global CLAUDE.md in: the main account's (~/.claude), the second account's, and the
 * one CLAUDE_CONFIG_DIR names. A CLAUDE.md there is the user's global file, which does not count as "a CLAUDE.md in or above the project".
 */
function configDirs(): string[] {
  const home = process.env.CODEWORKS_TEST_CLAUDE_HOME || os.homedir();
  return [path.dirname(MAIN_CLAUDE_MD()), path.join(home, path.basename(SECOND.dir)), ...(process.env.CLAUDE_CONFIG_DIR ? [path.resolve(process.env.CLAUDE_CONFIG_DIR)] : [])];
}

function exists(p: string): boolean { try { fs.lstatSync(p); return true; } catch { return false; } }

/** AGENTS.md read like CLAUDE.md is, plus "same file" when it is a link to the project's own CLAUDE.md (or the reverse). */
function readAgents(projectReal: string): CompatReport['agents'] {
  const r = readRuleFile(projectReal, 'AGENTS.md');
  const claudeIsLink = (() => { try { return fs.lstatSync(path.join(projectReal, 'CLAUDE.md')).isSymbolicLink(); } catch { return false; } })();
  if (r.state === 'not-a-file' || (r.state === 'ok' && claudeIsLink)) {
    // A link between the two files is the same file, not a problem: compare where they lead, without opening either.
    try {
      const a = fs.realpathSync(path.join(projectReal, 'AGENTS.md'));
      const c = fs.realpathSync(path.join(projectReal, 'CLAUDE.md'));
      if (a === c) return { state: 'same-file', text: null, bytes: 0, error: 'AGENTS.md and CLAUDE.md are the same file (one is a link to the other), so there is nothing to compare.' };
    } catch { /* not both there */ }
  }
  if (r.state !== 'ok' || r.text === null) return { state: r.state, text: null, bytes: 0, ...(r.error ? { error: r.error } : {}) };
  const shown = redactThenCut(r.text, 60_000, { lineCut: 'ellipsis' });
  return { state: 'ok', text: shown.text, bytes: Buffer.byteLength(r.text, 'utf8') };
}

export function compatReport(projectReal: string, opts: { stopAt?: string; settingsFile?: string } = {}): CompatReport {
  const agents = readAgents(projectReal);
  const claude = readRuleFile(projectReal, 'CLAUDE.md');
  const claudeFiles: string[] = [];
  const cfg = configDirs();
  const stop = opts.stopAt ? path.resolve(opts.stopAt) : path.parse(projectReal).root;
  let dir = projectReal;
  for (let i = 0; i < 64; i++) {
    for (const parts of CLAUDE_NAMES) {
      const full = path.join(dir, ...parts);
      // <config folder>/CLAUDE.md and <home>/.claude/CLAUDE.md are the global file, not a project one.
      if (cfg.includes(path.dirname(full))) continue;
      if (exists(full)) claudeFiles.push(full);
    }
    if (dir === stop || path.dirname(dir) === dir) break;
    dir = path.dirname(dir);
  }
  // Does CLAUDE.md, .claude/CLAUDE.md or CLAUDE.local.md of the project import AGENTS.md (an @AGENTS.md line outside backticks)?
  let imports = false;
  for (const parts of CLAUDE_NAMES) {
    const r = readUnder(projectReal, parts, 256 * 1024);
    if (r && 'text' in r && splitLines(r.text).some((l) => importsOf(l).some((x) => x === 'AGENTS.md' || x === './AGENTS.md'))) { imports = true; break; }
  }
  let settingPresent = false;
  const sf = opts.settingsFile ?? path.join(path.dirname(MAIN_CLAUDE_MD()), 'settings.json');
  const s = readUnder(path.dirname(sf), [path.basename(sf)], 256 * 1024);
  if (s && 'text' in s) { try { const j = JSON.parse(s.text) as { pluginConfigs?: Record<string, unknown> }; settingPresent = !!j && typeof j.pluginConfigs === 'object' && j.pluginConfigs !== null && Object.prototype.hasOwnProperty.call(j.pluginConfigs, SETTINGS_KEY); } catch { /* not JSON */ } }

  const hasAgents = agents.state === 'ok';
  let reads: CompatReport['loads']['reads'];
  let line: string;
  if (agents.state === 'same-file') { reads = 'CLAUDE.md'; line = 'AGENTS.md and CLAUDE.md are one file (one is a link to the other), so Claude reads that one file and there is nothing to add.'; }
  else if (claudeFiles.length) {
    const where = claudeFiles.length === 1 ? claudeFiles[0] : `${claudeFiles[0]} and ${claudeFiles.length - 1} more`;
    if (imports) { reads = 'both'; line = 'Claude reads CLAUDE.md, and CLAUDE.md imports AGENTS.md with an @AGENTS.md line, so it reads both.'; }
    else { reads = 'CLAUDE.md'; line = `By default Claude reads CLAUDE.md (found at ${where}) and not AGENTS.md${hasAgents ? ', so the shared instructions in AGENTS.md are not read' : ''}. An @AGENTS.md line in CLAUDE.md makes it read both.`; }
  } else if (hasAgents) { reads = 'AGENTS.md'; line = 'By default Claude reads AGENTS.md here, because there is no CLAUDE.md in this folder or any folder above it (Claude Code 2.1.277 or later; older versions do not read AGENTS.md at all).'; }
  else { reads = 'neither'; line = 'There is no AGENTS.md or CLAUDE.md in this project or above it.'; }
  if (settingPresent) line += ' A setting for how AGENTS.md is loaded is present in your Claude settings; it is not read here, so this line is for the default.';
  const trap = hasAgents && claude.state === 'missing' && claudeFiles.length === 0;
  return { project: projectReal, agents, claudeMd: { state: claude.state }, imports, claudeFiles, loads: { reads, line }, trap, settingPresent };
}
