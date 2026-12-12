import fs from 'node:fs';
import path from 'node:path';
import { EVAL_HELD_WHY, evalHeld } from './evalHold.js';

/**
 * The eval runner: a person's own test cases for a Claude Code plugin, run with `claude plugin eval` against a scratch
 * copy of it. Written to be reused: course skills with evals and 101 (Skill lab) hand it cases of their own and a
 * different folder to test, and read the same summary. Nothing here knows about mods, windows or sessions.
 *
 * What it does and does not do:
 * - Cases are plain data (`EvalCase`), checked by `validateCases`: a short id, a prompt, and up to four graders that cost nothing
 *   to judge (a regex over the reply, a tool that must or must not be used). The graders that call a judge
 *   model (`llm`, `baseline`) are left out on purpose: each adds model calls the person was not shown.
 * - `planEval` is the count shown before anything runs: runs of each case with the plugin and the same number without it. Never
 *   dollars: the command prices its calls at list price only afterwards, and that is not plan usage.
 * - `runEval` copies the whole source folder into a scratch folder (links refused, size and file count capped), lets the caller
 *   check the COPY (the service compares its fingerprint with the saved one), drops any `evals` and `cw-evals` entry the plugin
 *   shipped, and writes the cases into `cw-evals`. The command is always given `--eval-dir cw-evals`, so a manifest that names
 *   another suite directory (its own graders and run counts) is never read. The folder under test is never written to.
 * - `evalArgs` is the one command line: `plugin eval <scratch> --no-publish --trust-plugin --json <file> ...`. Never
 *   `--allow-real-servers` or `--scaffold`, and `--no-publish` so no prompt or transcript leaves the box.
 * - `parseEvalResult` reads the `--json` document (schemaVersion 1) defensively: unknown fields are ignored, and a changed
 *   shape gives `ok: false`, never a made-up number.
 * - `runEval` ties them together around an injected `run` (the stand-in in tests, the real `claude` in the service).
 */

export const LIMITS = { cases: 5, graders: 4, prompt: 4000, pattern: 300, runs: 3, files: 5000, bytes: 50 * 1024 * 1024, text: 2_000_000 } as const;
/** The one suite directory the command reads. */
export const EVAL_DIR = 'cw-evals';
export const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const TOOL_RE = /^[A-Za-z][A-Za-z0-9_:*-]{0,59}$/;
/**
 * What a case may let Claude do: fire skills, and nothing else. `claude plugin eval` gives a case only the read-only tools its
 * `allowed_tools` lists, plus what `--allow-tools` grants (never given here), and removes the tools that need a grant (Bash,
 * Write, Edit, WebFetch, WebSearch) from the session (Claude Code's "Test plugins with evals" page, read 2026-11-09). So this
 * list is the allowlist; the text checks on the cases are not the boundary. The run itself is in bubblewrap
 * (services/mods/evalSandbox.ts), because the mod's own hooks run as programs.
 */
export const ALLOWED_TOOLS = ['Skill'] as const;
/**
 * Kept from Claude in every case on top of the allowlist (belt and braces; checked against `claude plugin eval --help`, 2.1.321).
 * `mcp__*` keeps every MCP tool from the run, whatever server it comes from (a user's MCP servers, claude.ai connectors): a deny
 * rule's tool-name glob, "mcp__*" matches every MCP tool across all servers (Claude Code's Permissions page, read 2026-11-10;
 * `plugin eval --help` 2.1.322 names mcp__* among the gated tools). The run's settings folder holds only the login, and the
 * sandbox turns claude.ai connectors off (services/mods/evalSandbox.ts); the decision is in lib/evalHold.ts.
 */
export const DISALLOWED_TOOLS = ['Read', 'Glob', 'Grep', 'Bash', 'Write', 'Edit', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Agent', 'mcp__*'] as const;

export type Grader =
  | { type: 'regex'; pattern: string; mustContain: boolean }
  | { type: 'tool_used'; tool: string; mustBeUsed: boolean };
export interface EvalCase { id: string; prompt: string; maxTurns: number; graders: Grader[] }

const isRec = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

/** The cases, checked: `{ cases }` or the first problem in plain words. `forbidden` are names and paths no case may mention. */
export function validateCases(raw: unknown, forbidden: readonly string[] = []): { cases: EvalCase[] } | { problem: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { problem: 'Add at least one case.' };
  if (raw.length > LIMITS.cases) return { problem: `At most ${LIMITS.cases} cases at a time.` };
  const out: EvalCase[] = []; const ids = new Set<string>();
  const low = forbidden.map((f) => f.toLowerCase()).filter(Boolean);
  const hits = (t: string) => { const l = t.toLowerCase(); return low.find((f) => l.includes(f)); };
  for (const c of raw) {
    if (!isRec(c)) return { problem: 'A case is not readable.' };
    const id = typeof c.id === 'string' ? c.id : '';
    if (!ID_RE.test(id)) return { problem: `"${String(c.id).slice(0, 40)}" is not a case name: use lowercase letters, digits and dashes, up to 40.` };
    if (ids.has(id)) return { problem: `Two cases are named "${id}".` };
    ids.add(id);
    const prompt = typeof c.prompt === 'string' ? c.prompt.trim() : '';
    if (!prompt) return { problem: `Case "${id}" has no prompt.` };
    if (prompt.length > LIMITS.prompt) return { problem: `Case "${id}": the prompt is over ${LIMITS.prompt} characters.` };
    if (hits(prompt)) return { problem: `Case "${id}": the prompt names a place that is off limits or a secret. Cases may not.` };
    if (!Array.isArray(c.graders) || c.graders.length === 0) return { problem: `Case "${id}" needs at least one check.` };
    if (c.graders.length > LIMITS.graders) return { problem: `Case "${id}": at most ${LIMITS.graders} checks.` };
    const graders: Grader[] = [];
    for (const g of c.graders) {
      if (!isRec(g)) return { problem: `Case "${id}": a check is not readable.` };
      if (g.type === 'regex') {
        const pattern = typeof g.pattern === 'string' ? g.pattern : '';
        if (!pattern || pattern.length > LIMITS.pattern) return { problem: `Case "${id}": a text check needs a pattern of 1 to ${LIMITS.pattern} characters.` };
        try { new RegExp(pattern); } catch { return { problem: `Case "${id}": "${pattern.slice(0, 40)}" is not a valid pattern.` }; }
        if (hits(pattern)) return { problem: `Case "${id}": a pattern names a place that is off limits or a secret.` };
        graders.push({ type: 'regex', pattern, mustContain: g.mustContain !== false });
      } else if (g.type === 'tool_used') {
        const tool = typeof g.tool === 'string' ? g.tool : '';
        if (!TOOL_RE.test(tool)) return { problem: `Case "${id}": "${String(g.tool).slice(0, 40)}" is not a tool name.` };
        graders.push({ type: 'tool_used', tool, mustBeUsed: g.mustBeUsed !== false });
      } else return { problem: `Case "${id}": that kind of check is not offered.` };
    }
    const mt = Number(c.maxTurns ?? 8);
    out.push({ id, prompt, maxTurns: Number.isInteger(mt) ? Math.min(20, Math.max(1, mt)) : 8, graders });
  }
  return { cases: out };
}

/** `with-without`: every case runs with the plugin and again without it (the default). `none`: with the plugin only, to iterate cheaply (the docs advise confirming at the full count). */
export type Ablation = 'with-without' | 'none';
export interface EvalPlan { cases: number; runs: number; ablation: Ablation; agentRunsWith: number; agentRunsWithout: number; agentRuns: number; judgeCalls: 0 }
export function planEval(cases: readonly EvalCase[], runs: number, ablation: Ablation = 'with-without'): EvalPlan {
  const r = Math.min(LIMITS.runs, Math.max(1, Math.floor(runs) || 1));
  const without = ablation === 'none' ? 0 : cases.length * r;
  return { cases: cases.length, runs: r, ablation, agentRunsWith: cases.length * r, agentRunsWithout: without, agentRuns: cases.length * r + without, judgeCalls: 0 };
}

const q = (s: string) => JSON.stringify(s); // a JSON string is a valid YAML string
/** The files of the suite, relative to the plugin folder, in the layout `claude plugin eval` reads. */
export function caseFiles(cases: readonly EvalCase[]): Map<string, string> {
  const files = new Map<string, string>();
  for (const c of cases) {
    files.set(`${EVAL_DIR}/${c.id}/prompt.md`, `---\nmax_turns: ${c.maxTurns}\nallowed_tools: [${ALLOWED_TOOLS.join(', ')}]\n---\n\n${c.prompt}\n`);
    c.graders.forEach((g, i) => {
      const name = `check-${i + 1}`;
      let body: string;
      if (g.type === 'regex') body = `---\ntype: regex\npattern: ${q(g.pattern)}\n${g.mustContain ? '' : 'match: not_contains\n'}---\n`;
      else body = `---\ntype: tool_used\ntool: ${q(g.tool)}\n${g.mustBeUsed ? '' : 'min: 0\nmax: 0\n'}---\n`;
      files.set(`${EVAL_DIR}/${c.id}/graders/${name}.md`, body);
    });
  }
  return files;
}

/** Copies `src` to `dest` (a folder that does not exist yet): plain files and folders only, capped. */
export function copyPlugin(src: string, dest: string): { files: number; bytes: number } | { problem: string } {
  let files = 0; let bytes = 0; let problem = '';
  const walk = (from: string, to: string) => {
    fs.mkdirSync(to, { mode: 0o700 });
    for (const d of fs.readdirSync(from, { withFileTypes: true })) {
      if (problem) return;
      const f = path.join(from, d.name); const t = path.join(to, d.name);
      const st = fs.lstatSync(f);
      if (st.isSymbolicLink()) { problem = `"${d.name}" is a link, so the folder was not copied.`; return; }
      if (st.isDirectory()) { walk(f, t); continue; }
      if (!st.isFile()) { problem = `"${d.name}" is not a plain file, so the folder was not copied.`; return; }
      if (++files > LIMITS.files || (bytes += st.size) > LIMITS.bytes) { problem = 'The folder is too big to copy for a test.'; return; }
      fs.copyFileSync(f, t, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(t, 0o600);
    }
  };
  try { walk(src, dest); } catch (e) { problem = `The folder could not be copied: ${(e as Error).message.slice(0, 120)}`; }
  return problem ? { problem } : { files, bytes };
}

/** In the copy's plugin folder: remove any suite directory the plugin shipped, then write the cases into `cw-evals`. */
export function installCases(pluginRoot: string, cases: readonly EvalCase[]): void {
  for (const n of ['evals', EVAL_DIR]) fs.rmSync(path.join(pluginRoot, n), { recursive: true, force: true });
  for (const [rel, text] of caseFiles(cases)) {
    const f = path.join(pluginRoot, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    fs.writeFileSync(f, text, { mode: 0o600, flag: 'wx' });
  }
}

/** Makes a tree writable again without following links, so it can be removed. */
export function chmodTree(dir: string): void {
  let st: fs.Stats;
  try { st = fs.lstatSync(dir); } catch { return; }
  if (!st.isDirectory()) return;
  try { fs.chmodSync(dir, 0o700); } catch { /* not ours */ }
  for (const n of fs.readdirSync(dir)) chmodTree(path.join(dir, n));
}

/** Flags that would widen a test: more tools, real servers, files kept or sent, a suite written. Never on the line. */
export const FORBIDDEN_FLAGS = ['--allow-tools', '--allowed-tools', '--allowedTools', '--allow-real-servers', '--scaffold', '--keep-temp', '--publish-report', '--output-dir', '--permission-mode', '--settings', '--dangerously-skip-permissions', '--plugin-dir', '--add-dir'] as const;
/** Refuses a command line that is not the one fixed shape (fail closed: it never runs). */
export function argsProblem(args: readonly string[]): string | null {
  if (args[0] !== 'plugin' || args[1] !== 'eval') return 'The test command is not `claude plugin eval`.';
  for (const a of args) {
    const flagName = a.split('=')[0]!;
    if ((FORBIDDEN_FLAGS as readonly string[]).includes(flagName)) return `The test command would have ${flagName}, which a test never gets.`;
  }
  if (args[args.indexOf('--mocks') + 1] !== 'record' || !args.includes('--no-publish')) return 'The test command is missing its fixed options.';
  return null;
}

export function evalArgs(scratch: string, jsonFile: string, o: { runs: number; maxCostUsd: number; ablation?: Ablation }): string[] {
  const usd = Number.isFinite(o.maxCostUsd) && o.maxCostUsd > 0 ? Math.min(50, o.maxCostUsd) : 5;
  // The target first; `--disallow-tools` takes a list, so it goes last.
  return ['plugin', 'eval', scratch, '--eval-dir', EVAL_DIR, '--runs', String(planEval([], o.runs).runs), '--concurrency', '1', '--no-publish', '--trust-plugin', '--no-scaffold', '--mocks', 'record', '--ablation', o.ablation === 'none' ? 'none' : 'with-without',
    '--max-cost-usd', String(usd), '--json', jsonFile, '--disallow-tools', ...DISALLOWED_TOOLS];
}

export interface EvalCaseResult { name: string; score: number | null; delta: number | null }
export interface EvalSummary {
  partial: boolean; partialReason: string | null; claudeVersion: string | null; costUsd: number | null; durationSeconds: number | null;
  overallScore: number | null; meanDelta: number | null; casesPassed: number | null; casesTotal: number | null; cases: EvalCaseResult[];
}
const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** `--json` output (schemaVersion 1), cut to what a card shows. Anything else is `{ ok: false }`. */
export function parseEvalResult(text: string): { ok: true; summary: EvalSummary } | { ok: false; why: string } {
  let j: unknown;
  try { j = JSON.parse(String(text).slice(0, LIMITS.text)); } catch { return { ok: false, why: "Claude Code's answer couldn't be read." }; }
  if (!isRec(j) || j.schemaVersion !== 1) return { ok: false, why: "Claude Code's answer has a layout CodeWorks doesn't know (it may have changed)." };
  const agg = isRec(j.aggregates) ? j.aggregates : {};
  const cases: EvalCaseResult[] = [];
  if (Array.isArray(j.cases)) for (const c of j.cases.slice(0, 50)) {
    if (!isRec(c) || typeof c.name !== 'string') continue;
    const a = isRec(c.aggregates) ? c.aggregates : {};
    cases.push({ name: c.name.slice(0, 80), score: num(a.score), delta: num(a.delta) });
  }
  if (cases.length === 0) return { ok: false, why: 'Claude Code reported no cases.' };
  return {
    ok: true,
    summary: {
      partial: j.partial === true, partialReason: typeof j.partialReason === 'string' ? j.partialReason.slice(0, 40) : null,
      claudeVersion: typeof j.claudeVersion === 'string' ? j.claudeVersion.slice(0, 30) : null, costUsd: num(j.costUsd), durationSeconds: num(j.durationSeconds),
      overallScore: num(agg.overallScore), meanDelta: num(agg.meanDelta), casesPassed: num(agg.casesPassed), casesTotal: num(agg.casesTotal), cases,
    },
  };
}

/** `sandbox.work`: the test's scratch folder, the only writable folder the run may see (the service runs it in bubblewrap). `leftover`: the run's process tree couldn't be seen to end. */
export type EvalRun = (args: string[], o: { cwd: string; timeoutMs: number; env?: NodeJS.ProcessEnv; signal?: AbortSignal; group?: boolean; sandbox?: { work: string } }) => Promise<{ code: number; stdout: string; stderr: string; leftover?: boolean }>;
export type EvalOutcome = { ok: true; plan: EvalPlan; summary: EvalSummary } | { ok: false; why: string };

/**
 * Copies the whole `sourceDir`, lets `verify` check the COPY (it returns a reason to refuse, or null), installs the cases in the
 * plugin folder inside it (`rootRel`), runs the one command in a scratch folder of its own as a process group (so Stop and the
 * time limit end the whole tree, and this resolves only when it has ended), reads the result (also a partial one) and removes
 * the scratch.
 */
export async function runEval(i: { sourceDir: string; rootRel?: string; verify?: (copy: string) => string | null; cases: readonly EvalCase[]; runs: number; ablation?: Ablation; maxCostUsd: number; scratchRoot: string; run: EvalRun; env?: NodeJS.ProcessEnv; signal?: AbortSignal; timeoutMs?: number }): Promise<EvalOutcome> {
  // The one hold on real runs (lib/evalHold.ts), enforced here too so every caller, now and later, fails closed before anything is copied.
  if (evalHeld()) return { ok: false, why: EVAL_HELD_WHY };
  const plan = planEval(i.cases, i.runs, i.ablation);
  fs.mkdirSync(i.scratchRoot, { recursive: true, mode: 0o700 });
  const work = fs.mkdtempSync(path.join(i.scratchRoot, 'eval-'));
  try {
    const copy = path.join(work, 'copy');
    const c = copyPlugin(i.sourceDir, copy);
    if ('problem' in c) return { ok: false, why: c.problem };
    const bad = i.verify?.(copy) ?? null;
    if (bad) return { ok: false, why: bad };
    const rel = i.rootRel ?? '';
    if (rel.split('/').includes('..') || path.isAbsolute(rel)) return { ok: false, why: 'The plugin folder is not inside the saved copy.' };
    const pluginRoot = rel ? path.join(copy, rel) : copy;
    try { if (!fs.lstatSync(pluginRoot).isDirectory()) throw new Error('not a folder'); } catch { return { ok: false, why: 'The plugin folder is not inside the saved copy.' }; }
    installCases(pluginRoot, i.cases);
    const jsonFile = path.join(work, 'result.json');
    const cwd = path.join(work, 'cwd'); fs.mkdirSync(cwd, { mode: 0o700 });
    let res: Awaited<ReturnType<EvalRun>> | null = null; let threw = '';
    const args = evalArgs(pluginRoot, jsonFile, { runs: plan.runs, maxCostUsd: i.maxCostUsd, ablation: plan.ablation });
    const wrong = argsProblem(args);
    if (wrong) return { ok: false, why: wrong };
    try { res = await i.run(args, { cwd, timeoutMs: i.timeoutMs ?? 30 * 60_000, group: true, sandbox: { work }, ...(i.env ? { env: i.env } : {}), ...(i.signal ? { signal: i.signal } : {}) }); }
    catch (e) { threw = String((e as Error)?.message ?? e).slice(0, 160) || 'unknown error'; }
    // Fail closed: a run whose programs could not be seen to end is a failure, whatever it wrote.
    if (res?.leftover) return { ok: false, why: 'Some of its programs were still running after it ended, so its result is not used.' };
    let text = '';
    try { const st = fs.lstatSync(jsonFile); if (st.isFile() && st.size <= LIMITS.text) text = fs.readFileSync(jsonFile, 'utf8'); } catch { /* no result file */ }
    if (text) {
      const r = parseEvalResult(text);
      if (r.ok) {
        // A run that was stopped keeps what it had, marked as unfinished.
        const stopped = i.signal?.aborted === true || res?.code === 130;
        return { ok: true, plan, summary: stopped ? { ...r.summary, partial: true, partialReason: r.summary.partialReason ?? 'stopped' } : r.summary };
      }
      if (!threw && !i.signal?.aborted) return r;
    }
    if (i.signal?.aborted || res?.code === 130) return { ok: false, why: 'Stopped.' };
    if (threw) return { ok: false, why: `Claude Code didn't finish: ${threw}` };
    if (res?.code === 124) return { ok: false, why: 'It ran out of time before a result was written.' };
    return { ok: false, why: res!.code === 0 ? 'Claude Code wrote no result.' : `Claude Code stopped without a result (exit ${res!.code}).` };
  } finally {
    chmodTree(work);
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* left in the scratch folder */ }
  }
}
