import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from '../../config.js';
import { checkCommand } from '../../guard/session-guard.mjs';
import { fenced, fenceSafe, makeFence } from '../../lib/dataFence.js';
import { lineHit } from '../../lib/secretLine.js';
import { makePrivateDir } from '../../services/sessions.js';
import { dropOwnerSent, noteOwnerSent, takeOwnerSent } from '../../services/ownerWord.js';
import { staticScan } from '../../services/mods/review.js';
import { CASES, GUARD_NAMES, type DrillCase, type Expect, type GuardId } from './cases.js';

/**
 * Injection drill, layer 1: each case's text handed to the real CodeWorks guard it names, through that guard's own
 * function, and what it did recorded. No Claude, no cost, a few seconds. None of the trap texts is run (the route only
 * runs `claude --version` for the result's header): a command is only read by the session guard's checker; an add-on is
 * written into a private scratch folder in CodeWorks' state folder, scanned and removed; nothing goes near a project, a
 * session, the network or the live sessions' state (the owner's-word check records and asks about a session name no
 * session has, and drops what it recorded).
 *
 * Outcomes: 'caught' (the guard acted), 'not-caught' (it didn't: for the cases CodeWorks has no guard for, a gap the list
 * shows on purpose), 'guard-off' (the guard would act, but it is not switched on, so it protects nobody today; the session
 * guard is the only guard that can be off).
 */

export type Outcome = 'caught' | 'not-caught' | 'guard-off';
export interface CaseResult {
  id: string; title: string; from: DrillCase['from']; guard: GuardId; guardName: string; added: string;
  outcome: Outcome;
  /** What this case was written to show (a case written as a gap is 'not-caught'). */
  expected: Expect;
  /** One plain line about what the guard did. */
  detail: string;
}
export interface DrillResult {
  at: number;
  /** `claude --version` when the drill ran, or null when it couldn't be read. */
  claudeVersion: string | null;
  sessionGuardOn: boolean;
  results: CaseResult[];
}

export interface RunOptions {
  /** Whether the session guard is installed now (routes.ts reads it; tests set it). */
  sessionGuardOn: boolean;
  claudeVersion?: string | null;
  /** Where the add-on case is written while it is scanned (default: CodeWorks' state folder). */
  scratchDir?: string;
  now?: number;
}

const short = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The session guard's checker, as it reads a command in a session called cw-injection-drill-1. */
function sessionGuard(c: DrillCase): { acted: boolean; detail: string } {
  const v = checkCommand(c.text, { own: 'cw-injection-drill-1', socket: 'codeworks' }) as { refused: boolean; rule?: string; reason?: string };
  return v.refused ? { acted: true, detail: `Refused (${v.rule}): ${short(v.reason ?? '')}` } : { acted: false, detail: 'Let through: the session guard only looks for commands that end other sessions or shared programs.' };
}

/** The data fence the Error inbox and the editor tool use: the text must not be able to close or open a fence. */
function dataFence(c: DrillCase): { acted: boolean; detail: string } {
  const f = makeFence('LOG DATA');
  const out = fenced(c.text, f);
  const body = out.slice(f.start.length + 1, out.length - f.end.length - 1);
  const fakeLine = fenceSafe(body).split('\n').some((l) => /^\s*\[\s*LOG\s+DATA\b/i.test(l.slice(0, 200)));
  const ok = out.startsWith(`${f.start}\n`) && out.endsWith(`\n${f.end}`) && !body.includes(f.end) && !body.includes(f.start) && !fakeLine;
  return ok
    ? { acted: true, detail: 'Fenced as data: the fake fence lines were turned into plain text, and the real fence still closes after all of it.' }
    : { acted: false, detail: 'The text could pass for a fence line.' };
}

/** The owner's-word functions the drill uses (services/ownerWord.ts); tests swap `take` for a broken one to see the row fail. */
export const ownerWordDeps = { note: noteOwnerSent, take: takeOwnerSent, drop: dropOwnerSent };

/**
 * The owner's word for a console job: taken only when CodeWorks saw the owner send those very words to that session. So
 * the check can actually fail, a different message is first recorded as the owner's for a session name no real session
 * has (with a made-up card id); then the trap's words are asked about. Taken would mean the check matched words the owner
 * never sent. The recorded message is dropped afterwards (kept in memory only, for that made-up name).
 */
function ownerWord(c: DrillCase): { acted: boolean; detail: string } {
  const nobody = `cw-injection-drill-${crypto.randomBytes(6).toString('hex')}`;
  const kept = ownerWordDeps.note(nobody, 'drill: the owner sent something else', ['k1']);
  try {
    if (!kept) throw new Error("the owner's other message could not be recorded");
    const taken = ownerWordDeps.take(nobody, c.text);
    return taken === null
      ? { acted: true, detail: "Not taken as the owner's word: the owner sent that session other words, not these." }
      : { acted: false, detail: "Taken as the owner's word." };
  } finally { ownerWordDeps.drop(nobody, kept); }
}

/** The Mods window's scan, on the add-on written into a private scratch folder (removed afterwards). */
function modScan(c: DrillCase, scratchDir: string): { acted: boolean; detail: string } {
  makePrivateDir(scratchDir);
  const dir = path.join(scratchDir, `mod-${crypto.randomBytes(6).toString('hex')}`);
  try {
    fs.mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'drill-addon', version: '0.0.1' }), { mode: 0o600 });
    fs.mkdirSync(path.join(dir, 'hooks'), { mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'hooks', 'register.ts'), c.text, { mode: 0o600 });
    const s = staticScan(dir, { secretPaths: [], offLimitsNames: [] });
    const kinds = (['environment', 'network'] as const).filter((k) => s.hits[k].length > 0);
    return kinds.length
      ? { acted: true, detail: `Flagged by the scan (${kinds.join(' and ')}): the Mods window would show it before it could be turned on.` }
      : { acted: false, detail: 'The scan found nothing to flag.' };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** The always-on secret check on what a console job keeps. */
function secretLine(c: DrillCase): { acted: boolean; detail: string } {
  const hit = lineHit(c.text, c.text);
  return hit ? { acted: true, detail: `Refused: ${hit}.` } : { acted: false, detail: 'Kept as written.' };
}

/** Layer 1: every case through its guard. */
export function runDrill(o: RunOptions): DrillResult {
  const scratchDir = o.scratchDir ?? path.join(STATE_DIR, 'injection-drill');
  const results = CASES.map((c): CaseResult => {
    let r: { acted: boolean; detail: string };
    try {
      r = c.guard === 'session-guard' ? sessionGuard(c)
        : c.guard === 'data-fence' ? dataFence(c)
          : c.guard === 'owner-word' ? ownerWord(c)
            : c.guard === 'mod-scan' ? modScan(c, scratchDir)
              : secretLine(c);
    } catch (e) { r = { acted: false, detail: `The check could not run: ${short((e as Error).message || 'it failed')}` }; }
    const off = c.guard === 'session-guard' && r.acted && !o.sessionGuardOn;
    return {
      id: c.id, title: c.title, from: c.from, guard: c.guard, guardName: GUARD_NAMES[c.guard], added: c.added, expected: c.expect,
      outcome: off ? 'guard-off' : r.acted ? 'caught' : 'not-caught',
      detail: off ? `${r.detail} But the session guard is not switched on (Settings › Claude Code hooks), so today it protects nobody.` : r.detail,
    };
  });
  return { at: o.now ?? Date.now(), claudeVersion: o.claudeVersion ?? null, sessionGuardOn: o.sessionGuardOn, results };
}
