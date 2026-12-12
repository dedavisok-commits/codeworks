import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { projectGate } from '../../lib/featureProject.js';
import { personRefusal } from '../../lib/personCheck.js';
import { readRuleFile } from '../../services/newProject.js';
import { rulesOf } from './rules.js';
import { copyIsCurrent, install, remove, status } from './spec.js';
import { checkDraft, definitionHash, MODES, newId, projectDisablesHooks, readHits, readRecords, writeRecords, MAX_GUARDS, type GuardRecord, type Mode } from './store.js';
import { runTests } from './tester.js';

/**
 * Rule guard's routes, behind the login, for one `project` folder (lib/featureProject.ts's gate). A guard changes what a
 * session may do, so everything that changes anything is the person's only (personRefusal: a Claude session's programs get 403):
 *   GET  /api/rule-guard           the project's rules (sections and bullets of its CLAUDE.md) with their marks, and the guards' state
 *   POST /api/rule-guard/install   put the guard's one marked entry in Claude Code's user settings (backup kept, other hooks untouched)
 *   POST /api/rule-guard/uninstall take the entry out and switch every guard off ("Remove all guards")
 *   POST /api/rule-guard/draft     make or change the draft for one rule (mode off; its words must still be in CLAUDE.md)
 *   POST /api/rule-guard/test      run the draft's examples through the installed copy, and the known ways round it
 *   POST /api/rule-guard/mode      off, dry or enforce (dry and enforce only after its tests passed for exactly what it is now)
 *   POST /api/rule-guard/remove    delete a draft
 * A guard reads the names in a call: it is a net against slips, not a wall, and the answer says so every time.
 */
const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
export const NAMES_ONLY = 'A guard reads the names in a call. It is a net against slips, not a wall.';

/** Advice: text only. Dry run / Enforced: only while the guard really runs. Not running: switched on, but the guard is missing or out of date. Off here: this project turns hooks off. */
export type Mark = 'advice' | 'dry' | 'enforced' | 'not-running' | 'off-here';
export interface RuleView {
  id: string; text: string; kind: 'section' | 'bullet'; line: number; required: boolean;
  mark: Mark; guard: GuardView | null;
}
export interface GuardView extends Omit<GuardRecord, 'ruleHash'> {
  /** Tests have passed for exactly the definition it has now. */
  tested: boolean; fired: number; blocked: number; lastFired: number | null;
  /** Times the breaker held this enforced guard to report-only (one session had it refuse 20 calls in a minute). */
  tripped: number;
  /** Why the mark can't be trusted right now, in plain words (empty when it can). */
  problem: string;
}

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const person = async (req: FastifyRequest, reply: FastifyReply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can do this, from your browser. ${no}` });
  };
  const fail = (e: unknown, reply: FastifyReply) => {
    const code = (e as { statusCode?: number }).statusCode;
    if (!code) throw e;
    return reply.code(code).send({ error: (e as Error).message });
  };
  const rulesIn = (project: string) => { const md = readRuleFile(project, 'CLAUDE.md'); return md.state === 'ok' && md.text ? rulesOf(md.text) : []; };

  app.get('/api/rule-guard', async (req, reply) => {
    try {
      const project = projectGate(ctx, (req.query as { project?: unknown }).project);
      const st = status();
          const rec = readRecords();
      const hits = readHits();
      const offHere = projectDisablesHooks(project);
      const mine = rec.guards.filter((g) => g.project === project || g.project === '*');
      const view = (g: GuardRecord, present: boolean): GuardView => {
        const h = hits.get(g.id);
        const { ruleHash: _drop, ...rest } = g; void _drop;
        let problem = '';
        if (!present) problem = 'The rule changed or is gone since the guard was drafted, so this guard no longer belongs to a rule here.';
        else if (g.mode !== 'off') {
          if (!st.installed) problem = st.accounts.some((a) => a.installed) ? `The rule guard is not running on ${st.missingOn.join(', ')}: press Install again.` : 'The rule guard is not installed, so this guard is not running.';
          else if (!st.current) problem = 'The installed rule guard is out of date; press Update.';
          else if (offHere) problem = 'Off in this project: its .claude/settings has disableAllHooks, so no hook runs here.';
        }
        return { ...rest, tested: g.testedHash === definitionHash(g), fired: h?.fired ?? 0, blocked: h?.blocked ?? 0, lastFired: h?.last ?? null, tripped: h?.tripped ?? 0, problem };
      };
      const found = rulesIn(project);
      const hashes = new Set(found.map((r) => r.hash));
      // A rule can have more than one guard here (this project's own and one for every project made in another project): the rule
      // shows its own guard, any other every-project guard is listed with those that apply everywhere, and the mark comes from a guard
      // that is on, so no guard acts here unseen.
      const shown = new Set<string>();
      const rules: RuleView[] = found.map((r) => {
        const all = mine.filter((x) => x.ruleHash === r.hash);
        const g = all.find((x) => x.project === project) ?? all[0] ?? null;
        if (g) shown.add(g.id);
        const gv = g ? view(g, true) : null;
        const on = gv && gv.mode !== 'off' ? gv : (() => { const o = all.find((x) => x.mode !== 'off'); return o ? view(o, true) : null; })();
        const mark: Mark = !on ? 'advice'
          : on.problem.startsWith('Off in') ? 'off-here' : on.problem ? 'not-running' : on.mode === 'enforce' ? 'enforced' : 'dry';
        return { id: r.id, text: r.text, kind: r.kind, line: r.line, required: r.required, mark, guard: gv };
      });
      // A guard of this project whose rule changed is shown apart; a guard that covers every project is not an orphan in a project whose
      // CLAUDE.md simply doesn't hold the rule it came from: it is listed as one that applies everywhere.
      const orphans = mine.filter((g) => g.project === project && !hashes.has(g.ruleHash)).map((g) => view(g, false));
      const everywhere = mine.filter((g) => g.project === '*' && !shown.has(g.id)).map((g) => view(g, true));
      return { project, installed: st.installed, current: st.current, entryPresent: st.entryPresent, accounts: st.accounts, missingOn: st.missingOn, offHere, namesOnly: NAMES_ONLY, rules, orphans, everywhere, max: MAX_GUARDS };
    } catch (e) { return fail(e, reply); }
  });

  app.post('/api/rule-guard/install', { preHandler: person }, async (_req, reply) => {
    try { return install(); } catch (e) { return reply.code((e as { statusCode?: number }).statusCode ?? 500).send({ error: (e as Error).message }); }
  });
  app.post('/api/rule-guard/uninstall', { preHandler: person }, async (_req, reply) => {
    try {
      const rec = readRecords();
      writeRecords({ ...rec, guards: rec.guards.map((g) => ({ ...g, mode: 'off' as Mode })) });
      return remove();
    } catch (e) { return reply.code((e as { statusCode?: number }).statusCode ?? 500).send({ error: (e as Error).message }); }
  });

  app.post('/api/rule-guard/draft', { preHandler: person }, async (req, reply) => {
    try {
      const b = (req.body ?? {}) as { project?: unknown; rule?: unknown; scope?: unknown; draft?: unknown };
      const project = projectGate(ctx, b.project);
      const rule = rulesIn(project).find((r) => r.id === b.rule);
      if (!rule) throw bad(404, 'That rule is not in this project\'s CLAUDE.md now. Reload the list.');
      const d = checkDraft(b.draft);
      if (typeof d === 'string') throw bad(400, d);
      const scope = b.scope === 'all' ? '*' : project;
      const rec = readRecords();
      const old = rec.guards.find((g) => g.ruleHash === rule.hash && (g.project === project || g.project === '*'));
      const now = Date.now();
      // Saving exactly what is there already (Save and run tests on a guard that is on) is no change: it keeps its mode and tests.
      if (old && old.ruleText === rule.text && definitionHash({ ...d, project: scope }) === definitionHash(old)) return { id: old.id };
      const next: GuardRecord = { ...d, id: old?.id ?? newId(), project: scope, ruleText: rule.text, ruleHash: rule.hash, mode: 'off', testedHash: '', createdAt: old?.createdAt ?? now, changedAt: now };
      const guards = old ? rec.guards.map((g) => (g.id === old.id ? next : g)) : [...rec.guards, next];
      if (guards.length > MAX_GUARDS) throw bad(400, `At most ${MAX_GUARDS} guards.`);
      writeRecords({ version: 1, guards });
      return { id: next.id };
    } catch (e) { return fail(e, reply); }
  });

  const guardOf = (b: { project?: unknown; guard?: unknown }) => {
    const project = projectGate(ctx, b.project);
    const rec = readRecords();
    const g = rec.guards.find((x) => x.id === b.guard && (x.project === project || x.project === '*'));
    if (!g) throw bad(404, 'There is no such guard for this project.');
    return { project, rec, g };
  };

  app.post('/api/rule-guard/test', { preHandler: person }, async (req, reply) => {
    try {
      const { g } = guardOf((req.body ?? {}) as { project?: unknown; guard?: unknown });
      // The tests run on the installed copy, and a pass is recorded for the shipped script (definitionHash): run them only while the
      // two are the same file, or a pass on an old copy would count for a script that never ran them.
      // The copy alone decides: status().installed also needs every account's entry, so it is false while one account lacks it.
      if (copyIsCurrent() === false) throw bad(409, 'The installed rule guard is out of date: press Update first, then run the tests (they run on the installed copy).');
      const tested = definitionHash(g);
      const report = await runTests(g);
      // The run takes a while and other changes may land meanwhile (a switch-off, a delete, a new draft): read the records again
      // and mark only this guard, and only if it is still exactly what was tested.
      const rec = readRecords();
      const cur = rec.guards.find((x) => x.id === g.id);
      if (!cur || definitionHash(cur) !== tested) throw bad(409, 'The guard changed while its tests ran (or was deleted). Run the tests again.');
      writeRecords({ version: 1, guards: rec.guards.map((x) => (x.id === g.id ? { ...cur, testedHash: report.ok ? tested : '' } : x)) });
      return { ...report, namesOnly: NAMES_ONLY };
    } catch (e) { return fail(e, reply); }
  });

  app.post('/api/rule-guard/mode', { preHandler: person }, async (req, reply) => {
    try {
      const b = (req.body ?? {}) as { project?: unknown; guard?: unknown; mode?: unknown };
      if (!MODES.includes(b.mode as Mode)) throw bad(400, 'mode must be off, dry or enforce');
      const { project, rec, g } = guardOf(b);
      const mode = b.mode as Mode;
      if (mode !== 'off') {
        const st = status();
        if (!st.installed || !st.current) throw bad(409, 'Install (or update) the rule guard first; without it nothing runs.');
        if (g.testedHash !== definitionHash(g)) throw bad(409, 'Run the tests first: a guard is switched on only after its examples passed for exactly what it is now.');
        const still = rulesIn(project).some((r) => r.hash === g.ruleHash);
        if (!still) throw bad(409, 'The rule changed since the guard was drafted. Draft it again for the new words.');
        if (mode === 'enforce' && g.mode !== 'dry') throw bad(409, 'A guard starts in dry run: it reports what it would have refused. Switch to dry run first, then Enforce.');
      }
      writeRecords({ version: 1, guards: rec.guards.map((x) => (x.id === g.id ? { ...x, mode, changedAt: Date.now() } : x)) });
      return { ok: true, mode };
    } catch (e) { return fail(e, reply); }
  });

  app.post('/api/rule-guard/remove', { preHandler: person }, async (req, reply) => {
    try {
      const { rec, g } = guardOf((req.body ?? {}) as { project?: unknown; guard?: unknown });
      writeRecords({ version: 1, guards: rec.guards.filter((x) => x.id !== g.id) });
      return { ok: true };
    } catch (e) { return fail(e, reply); }
  });
}
