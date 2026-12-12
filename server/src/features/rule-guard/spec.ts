import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR } from '../../config.js';
import { SECOND } from '../../services/accounts.js';
import * as kit from '../../guard/install.js';
import type { GuardSpec, GuardStatus } from '../../guard/install.js';

/**
 * The rule guard as the one guard installer (guard/install.ts) takes it: one marked PreToolUse entry in Claude Code's user settings
 * that runs guard/rule-guard.mjs (copied whole into CodeWorks' data folder) before the tools a rule can cover. The rules are data in
 * <data>/rule-guards/rules.json, so adding a rule never touches the settings file again. The installer tries the new copy on a call it
 * must refuse (the built-in test word) and one it must let through before it changes anything, keeps the settings backup, and
 * changes only its own marked entry; every other hook stays as it was. Honest limits: it fails open when it cannot run, and a session
 * that can write the settings file or the rules file can change it.
 */
export const RULE_GUARD_MARKER = '# codeworks-rule-guard';
export const SELFTEST_WORD = 'codeworks-rule-guard-selftest';
/** Every tool a rule can cover (the entry's matcher); a rule's own list narrows it. */
export const RULE_GUARD_TOOLS = ['Bash', 'Monitor', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read'] as const;
export type RuleTool = (typeof RULE_GUARD_TOOLS)[number];

export const RULE_GUARD: GuardSpec = {
  name: 'rule guard', marker: RULE_GUARD_MARKER, event: 'PreToolUse', matcher: RULE_GUARD_TOOLS.join('|'), timeout: 10,
  source: fileURLToPath(new URL('../../guard/rule-guard.mjs', import.meta.url)), copyName: 'rule-guard.mjs',
  checks: [
    { input: { tool_name: 'Bash', tool_input: { command: `echo ${SELFTEST_WORD}` } }, exit: 2 },
    { input: { tool_name: 'Bash', tool_input: { command: 'echo ok' } }, exit: 0 },
  ],
};

export const guardDir = () => path.join(DATA_DIR, 'rule-guards');
export const rulesFile = () => path.join(guardDir(), 'rules.json');
export const recordsFile = () => path.join(guardDir(), 'records.json');
export const hitsFile = () => path.join(guardDir(), 'hits.jsonl');
export const copyPath = () => path.join(DATA_DIR, 'rule-guard.mjs');

/**
 * Claude Code's user settings files, one per account folder: the Main account's (~/.claude) and, when its folder exists and is a
 * different place, the second account's (services/accounts.ts SECOND). A session on either account runs the guard only if its own
 * settings hold the entry. Tests point CODEWORKS_TEST_CLAUDE_HOME at a throwaway home; under a test runner without it this throws, so
 * a test can never reach the real ~/.claude (hearing.ts does the same).
 */
export function settingsPaths(): Array<{ account: string; path: string }> {
  const home = process.env.CODEWORKS_TEST_CLAUDE_HOME;
  if (process.env.VITEST && !home) throw new Error('A test touched Claude Code\'s settings without a throwaway CODEWORKS_TEST_CLAUDE_HOME');
  const base = home || os.homedir();
  const candidates: Array<{ account: string; dir: string }> = [{ account: 'Main', dir: path.join(base, '.claude') }];
  const second = path.join(base, path.basename(SECOND.dir));
  try { if (fs.statSync(second).isDirectory()) candidates.push({ account: path.basename(SECOND.dir) === '.claude2' ? 'claude2' : 'Second', dir: second }); } catch { /* no second account */ }
  const real = (p: string): string | null => { try { return fs.realpathSync(p); } catch { return null; } };
  const roots = candidates.map((c) => real(c.dir)).filter((x): x is string => !!x);
  const out: Array<{ account: string; path: string }> = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    const file = path.join(c.dir, 'settings.json');
    // A settings.json that is a link is followed to the real file, which must lie inside one of the account folders (a link leading
    // elsewhere is never written through), and one real file is installed once, however many accounts lead to it.
    const target = real(file) ?? (real(c.dir) ? path.join(real(c.dir) as string, 'settings.json') : null);
    if (!target) continue;
    if (!roots.some((r) => target === r || target.startsWith(r + path.sep))) {
      if (c.account === 'Main') throw Object.assign(new Error('Claude Code\'s settings.json is a link that leads outside its folder, so the rule guard does not change it.'), { statusCode: 409 });
      continue;
    }
    if (seen.has(target)) continue;
    seen.add(target);
    out.push({ account: c.account, path: file });
  }
  return out;
}
export const settingsPath = (): string => settingsPaths()[0].path;

function installOptionsFor(settings: string): kit.GuardInstallOptions {
  const q = kit.shellWord;
  return { settingsPath: settings, script: copyPath(), node: process.execPath, args: `--rules ${q(rulesFile())} --hits ${q(hitsFile())}` };
}
export const installOptions = (): kit.GuardInstallOptions => installOptionsFor(settingsPath());

export interface AccountStatus { account: string; installed: boolean; current: boolean; entryPresent: boolean }
export interface RuleGuardStatus extends GuardStatus { accounts: AccountStatus[]; /** Some account's settings do not hold a current entry. */ missingOn: string[] }
export function status(): RuleGuardStatus {
  const per = settingsPaths().map((p) => ({ account: p.account, st: kit.guardStatus(RULE_GUARD, installOptionsFor(p.path)) }));
  const main = per[0].st;
  const accounts = per.map((x) => ({ account: x.account, installed: x.st.installed, current: x.st.current, entryPresent: x.st.entryPresent }));
  return {
    ...main, installed: accounts.every((a) => a.installed), current: accounts.every((a) => a.current), entryPresent: accounts.some((a) => a.entryPresent),
    accounts, missingOn: accounts.filter((a) => !a.installed || !a.current).map((a) => a.account),
  };
}

/** A copy of CodeWorks started for tests or tries (its own data folder) must not change the real Claude Code settings. */
export function installRefusal(): string | null {
  if (process.env.CODEWORKS_DATA_DIR && !process.env.CODEWORKS_TEST_CLAUDE_HOME) return 'This is a test copy of CodeWorks (it has its own data folder), so it does not change the real Claude Code settings. Install the rule guard from the real CodeWorks.';
  return null;
}
export function install(): RuleGuardStatus {
  const no = installRefusal();
  if (no) throw Object.assign(new Error(no), { statusCode: 409 });
  for (const p of settingsPaths()) kit.installGuard(RULE_GUARD, installOptionsFor(p.path));
  return status();
}
export function remove(): RuleGuardStatus {
  for (const p of settingsPaths()) kit.removeGuard(RULE_GUARD, installOptionsFor(p.path));
  return status();
}

/**
 * Whether the shared copy (the file every account's entry runs) is what the shipped script makes now: null when there is no copy.
 * Decided by the copy alone, not by status(), whose "installed" also needs every account's entry.
 */
export function copyIsCurrent(): boolean | null {
  let have: Buffer;
  try { have = fs.readFileSync(copyPath()); } catch { return null; }
  try { return kit.guardCopy(RULE_GUARD, RULE_GUARD.source).equals(have); } catch { return false; }
}

/** The hash of the guard script as shipped: part of a guard's definition hash, so a changed script means tests must be run again. */
export function scriptHash(): string {
  try { return crypto.createHash('sha256').update(fs.readFileSync(RULE_GUARD.source)).digest('hex'); } catch { return ''; }
}
