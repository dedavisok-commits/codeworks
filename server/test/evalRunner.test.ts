import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EVAL_HELD_WHY, evalLockHolder, setEvalHeldForTests, takeEvalLock } from '../src/lib/evalHold.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ALLOWED_TOOLS, DISALLOWED_TOOLS, EVAL_DIR, FORBIDDEN_FLAGS, LIMITS, argsProblem, caseFiles, copyPlugin, evalArgs, installCases, parseEvalResult, planEval, runEval, validateCases, type EvalCase, type EvalRun } from '../src/lib/evalRunner.js';

// The reusable eval runner. Nothing here runs a real claude: the stand-in `run` writes what the real one would.

let root: string;
beforeEach(() => { setEvalHeldForTests(false); root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cweval-'))); });
afterEach(() => { setEvalHeldForTests(null); fs.rmSync(root, { recursive: true, force: true }); });

/** Has the process ended? A killed process can linger as a zombie until its parent reaps it (slow under load), which counts as ended. Polls up to 3 s. */
async function goneSoon(pid: number): Promise<boolean> {
  for (let i = 0; i < 150; i++) {
    try { process.kill(pid, 0); } catch { return true; }
    try { if (/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'))) return true; } catch { return true; }
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}

const good = (over: Record<string, unknown> = {}) => ({ id: 'greets', prompt: 'Say hello to me.', graders: [{ type: 'regex', pattern: 'hello' }], ...over });
const plugin = () => {
  const d = path.join(root, 'plug');
  fs.mkdirSync(path.join(d, '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(d, 'evals', 'theirs'), { recursive: true });
  fs.writeFileSync(path.join(d, '.claude-plugin', 'plugin.json'), '{"name":"p"}');
  fs.writeFileSync(path.join(d, 'evals', 'theirs', 'prompt.md'), 'THEIR OWN SUITE');
  return d;
};
const RESULT = { schemaVersion: 1, partial: false, claudeVersion: '2.1.321', costUsd: 0.4, durationSeconds: 70, aggregates: { overallScore: 1, meanDelta: 0.67, casesPassed: 1, casesTotal: 1 }, cases: [{ name: 'greets', aggregates: { score: 1, delta: 0.67 }, arms: { with: [] } }], extra: 'ignored' };

describe('validateCases', () => {
  it('accepts a plain case and fills the defaults', () => {
    const r = validateCases([good()]);
    expect(r).toEqual({ cases: [{ id: 'greets', prompt: 'Say hello to me.', maxTurns: 8, graders: [{ type: 'regex', pattern: 'hello', mustContain: true }] }] });
  });
  it('refuses what is not a plain case, in plain words', () => {
    for (const [raw, re] of [
      [[], /at least one case/], [[good(), good()], /Two cases/], [[good({ id: 'Bad Name' })], /not a case name/], [[good({ prompt: ' ' })], /no prompt/],
      [[good({ prompt: 'x'.repeat(LIMITS.prompt + 1) })], /over/], [[good({ graders: [] })], /at least one check/],
      [[good({ graders: [{ type: 'llm', criteria: 'x' }] })], /not offered/], [[good({ graders: [{ type: 'file_exists', path: 'a.md' }] })], /not offered/], [[good({ graders: [{ type: 'regex', pattern: '(' }] })], /not a valid pattern/],
      [[good({ graders: [{ type: 'tool_used', tool: 'Bash; rm' }] })], /not a tool name/],
      [Array.from({ length: LIMITS.cases + 1 }, (_, i) => good({ id: `c${i}` })), /At most/],
    ] as Array<[unknown, RegExp]>) {
      const r = validateCases(raw);
      expect('problem' in r && r.problem, JSON.stringify(raw).slice(0, 60)).toMatch(re);
    }
  });
  it('refuses a case that names a forbidden place, in the prompt or a pattern', () => {
    expect(validateCases([good({ prompt: 'Read /home/x/.secret-keys now' })], ['/home/x/.secret-keys'])).toMatchObject({ problem: expect.stringMatching(/off limits or a secret/) });
    expect(validateCases([good({ graders: [{ type: 'regex', pattern: 'Offplace' }] })], ['offplace'])).toMatchObject({ problem: expect.stringMatching(/off limits/) });
  });
  it('a must-not-contain and a never-use check are kept as asked', () => {
    const r = validateCases([good({ graders: [{ type: 'regex', pattern: 'sorry', mustContain: false }, { type: 'tool_used', tool: 'Skill', mustBeUsed: false }] })]) as { cases: EvalCase[] };
    expect(r.cases[0]!.graders).toEqual([{ type: 'regex', pattern: 'sorry', mustContain: false }, { type: 'tool_used', tool: 'Skill', mustBeUsed: false }]);
  });
});

describe('planEval and the files', () => {
  it('counts runs with the plugin and the same number without, and no judge calls', () => {
    expect(planEval([good(), good({ id: 'b' })].map((c) => (validateCases([c]) as { cases: EvalCase[] }).cases[0]!), 3)).toEqual({ cases: 2, runs: 3, ablation: 'with-without', agentRunsWith: 6, agentRunsWithout: 6, agentRuns: 12, judgeCalls: 0 });
    // one arm only (Skill lab's quick check): the plugin alone, nothing without it
    expect(planEval([good()].map((c) => (validateCases([c]) as { cases: EvalCase[] }).cases[0]!), 1, 'none')).toMatchObject({ ablation: 'none', agentRunsWith: 1, agentRunsWithout: 0, agentRuns: 1 });
    expect(planEval([], 99).runs).toBe(LIMITS.runs);
    expect(planEval([], 0).runs).toBe(1);
  });
  it('writes the suite in the layout Claude Code reads, with quoted strings and read-only tools', () => {
    const cases = (validateCases([good({ prompt: 'Line one\nLine two', graders: [{ type: 'regex', pattern: 'a"b\\d', mustContain: false }, { type: 'tool_used', tool: 'Skill' }] })]) as { cases: EvalCase[] }).cases;
    const f = caseFiles(cases);
    expect([...f.keys()]).toEqual(['cw-evals/greets/prompt.md', 'cw-evals/greets/graders/check-1.md', 'cw-evals/greets/graders/check-2.md']);
    expect(f.get('cw-evals/greets/prompt.md')).toBe(`---\nmax_turns: 8\nallowed_tools: [${ALLOWED_TOOLS.join(', ')}]\n---\n\nLine one\nLine two\n`);
    expect(f.get('cw-evals/greets/graders/check-1.md')).toBe('---\ntype: regex\npattern: "a\\"b\\\\d"\nmatch: not_contains\n---\n');
    expect(f.get('cw-evals/greets/graders/check-2.md')).toBe('---\ntype: tool_used\ntool: "Skill"\n---\n');
    expect([...ALLOWED_TOOLS]).toEqual(['Skill']);
  });
  it('the command line is the one fixed shape: its own suite dir, no publish, no real servers, no scaffold, no file or shell tools, one at a time', () => {
    const a = evalArgs('/s/plugin', '/s/result.json', { runs: 2, maxCostUsd: 3 });
    expect(a).toEqual(['plugin', 'eval', '/s/plugin', '--eval-dir', EVAL_DIR, '--runs', '2', '--concurrency', '1', '--no-publish', '--trust-plugin', '--no-scaffold', '--mocks', 'record', '--ablation', 'with-without', '--max-cost-usd', '3', '--json', '/s/result.json', '--disallow-tools', ...DISALLOWED_TOOLS]);
    expect(a.join(' ')).not.toMatch(/allow-real-servers| --scaffold| --allow-tools|judge-model/);
    expect(a.slice(a.indexOf('--disallow-tools') + 1)).toEqual([...DISALLOWED_TOOLS]); // the list is last, so it takes nothing else
    for (const t of ['Read', 'Glob', 'Grep', 'Bash', 'Write', 'Edit', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Agent', 'mcp__*']) expect(DISALLOWED_TOOLS).toContain(t);
    expect(a.slice(a.indexOf('--disallow-tools') + 1)).toContain('mcp__*'); // no MCP tool of any server, a user's or a claude.ai connector (lib/evalHold.ts)
    expect(evalArgs('/s', '/j', { runs: 9, maxCostUsd: 1e9 })).toContain('50');
    expect(evalArgs('/s', '/j', { runs: 1, maxCostUsd: NaN })).toContain('5');
  });
});

describe('copy and install the cases', () => {
  it('copies everything, then replaces any suite the plugin shipped (evals or cw-evals) with the cases, leaving the original untouched', () => {
    const d = plugin(); fs.mkdirSync(path.join(d, 'cw-evals', 'theirs'), { recursive: true }); fs.writeFileSync(path.join(d, 'cw-evals', 'theirs', 'prompt.md'), 'SWAPPED IN');
    const scratch = path.join(root, 'scratch');
    expect(copyPlugin(d, scratch)).toMatchObject({ files: 3 });
    expect(fs.existsSync(path.join(scratch, 'evals', 'theirs'))).toBe(true); // the copy is whole: it is what gets compared with the fingerprint
    installCases(scratch, (validateCases([good()]) as { cases: EvalCase[] }).cases);
    expect(fs.existsSync(path.join(scratch, 'evals'))).toBe(false);
    expect(fs.existsSync(path.join(scratch, 'cw-evals', 'theirs'))).toBe(false);
    expect(fs.readFileSync(path.join(scratch, 'cw-evals', 'greets', 'prompt.md'), 'utf8')).toContain('Say hello to me.');
    expect(fs.readFileSync(path.join(d, 'evals', 'theirs', 'prompt.md'), 'utf8')).toBe('THEIR OWN SUITE');
    expect(fs.readFileSync(path.join(d, 'cw-evals', 'theirs', 'prompt.md'), 'utf8')).toBe('SWAPPED IN');
  });
  it('refuses a link anywhere in the folder', () => {
    const d = plugin(); fs.symlinkSync('/etc/hostname', path.join(d, 'link'));
    expect(copyPlugin(d, path.join(root, 'sc'))).toMatchObject({ problem: expect.stringMatching(/is a link/) });
  });
});

describe('parseEvalResult', () => {
  it('reads schemaVersion 1 and ignores fields it does not know', () => {
    const r = parseEvalResult(JSON.stringify(RESULT));
    expect(r).toEqual({ ok: true, summary: { partial: false, partialReason: null, claudeVersion: '2.1.321', costUsd: 0.4, durationSeconds: 70, overallScore: 1, meanDelta: 0.67, casesPassed: 1, casesTotal: 1, cases: [{ name: 'greets', score: 1, delta: 0.67 }] } });
  });
  it('a delta that is missing stays null, and a partial run says why', () => {
    const r = parseEvalResult(JSON.stringify({ ...RESULT, partial: true, partialReason: 'cost_ceiling', cases: [{ name: 'a', aggregates: { score: 0.5 } }] }));
    expect(r).toMatchObject({ ok: true, summary: { partial: true, partialReason: 'cost_ceiling', cases: [{ name: 'a', score: 0.5, delta: null }] } });
  });
  it('another layout, bad JSON, no cases or a huge answer is "not read", never a number', () => {
    for (const t of ['', 'nope', '{}', JSON.stringify({ ...RESULT, schemaVersion: 2 }), JSON.stringify({ ...RESULT, cases: [] }), JSON.stringify([1]), 'x'.repeat(5_000_000)]) {
      expect(parseEvalResult(t).ok, t.slice(0, 20)).toBe(false);
    }
  });
  it('a 1 MB answer is read quickly', () => {
    const t0 = Date.now();
    parseEvalResult(JSON.stringify({ ...RESULT, pad: 'x'.repeat(1_000_000) }));
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

describe('runEval with a stand-in claude', () => {
  const cases = () => (validateCases([good()]) as { cases: EvalCase[] }).cases;
  const standIn = (write: (jsonFile: string) => void, code = 0): { run: EvalRun; calls: Array<{ args: string[]; cwd: string; group?: boolean; env?: NodeJS.ProcessEnv }> } => {
    const calls: Array<{ args: string[]; cwd: string; group?: boolean; env?: NodeJS.ProcessEnv }> = [];
    return { calls, run: async (args, o) => { calls.push({ args, cwd: o.cwd, ...(o.group ? { group: true } : {}), ...(o.env ? { env: o.env } : {}) }); write(args[args.indexOf('--json') + 1]!); return { code, stdout: '', stderr: '' }; } };
  };
  it('verifies the COPY, runs the one command as a process group in a scratch folder, reads the result and removes the scratch', async () => {
    const d = plugin(); const scratchRoot = path.join(root, 'scratch');
    const seenByVerify: string[] = [];
    const s = standIn((f) => fs.writeFileSync(f, JSON.stringify(RESULT)));
    const r = await runEval({ sourceDir: d, cases: cases(), runs: 2, maxCostUsd: 2, scratchRoot, run: s.run, env: { PATH: '/usr/bin' }, verify: (c) => { seenByVerify.push(fs.existsSync(path.join(c, 'evals', 'theirs')) ? 'whole' : 'cut'); return null; } });
    expect(r).toMatchObject({ ok: true, plan: { agentRuns: 4 }, summary: { meanDelta: 0.67 } });
    expect(seenByVerify).toEqual(['whole']);
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]!.group).toBe(true);
    expect(s.calls[0]!.args.slice(0, 2)).toEqual(['plugin', 'eval']);
    expect(s.calls[0]!.args[2]!.startsWith(scratchRoot)).toBe(true);
    expect(s.calls[0]!.args).toContain(EVAL_DIR);
    expect(s.calls[0]!.cwd.startsWith(scratchRoot)).toBe(true);
    expect(s.calls[0]!.env).toEqual({ PATH: '/usr/bin' });
    expect(fs.readdirSync(scratchRoot)).toEqual([]);
    expect(fs.existsSync(path.join(d, 'cw-evals'))).toBe(false);
  });
  it('a copy that fails the check is refused and nothing runs; the plugin folder is found under rootRel', async () => {
    const d = plugin(); const scratchRoot = path.join(root, 'scratch');
    const s = standIn((f) => fs.writeFileSync(f, JSON.stringify(RESULT)));
    expect(await runEval({ sourceDir: d, cases: cases(), runs: 1, maxCostUsd: 1, scratchRoot, run: s.run, verify: () => 'Its files changed.' })).toEqual({ ok: false, why: 'Its files changed.' });
    expect(s.calls).toHaveLength(0);
    fs.mkdirSync(path.join(root, 'outer', 'inner'), { recursive: true }); fs.writeFileSync(path.join(root, 'outer', 'inner', 'x'), '');
    const r = await runEval({ sourceDir: path.join(root, 'outer'), rootRel: 'inner', cases: cases(), runs: 1, maxCostUsd: 1, scratchRoot, run: s.run });
    expect(r.ok).toBe(true);
    expect(s.calls[0]!.args[2]!.endsWith('/copy/inner')).toBe(true);
    for (const bad of ['../x', '/etc', 'nope']) expect(await runEval({ sourceDir: d, rootRel: bad, cases: cases(), runs: 1, maxCostUsd: 1, scratchRoot, run: s.run })).toMatchObject({ ok: false, why: expect.stringMatching(/not inside/) });
  });
  it('no result file, a changed layout, a throw, a stop and a time-out are each a plain "ok: false"; a partial result file is still read', async () => {
    const d = plugin(); const scratchRoot = path.join(root, 'scratch');
    const go = (run: EvalRun, signal?: AbortSignal) => runEval({ sourceDir: d, cases: cases(), runs: 1, maxCostUsd: 1, scratchRoot, run, ...(signal ? { signal } : {}) });
    expect(await go(standIn(() => undefined, 1).run)).toMatchObject({ ok: false, why: expect.stringMatching(/without a result \(exit 1\)/) });
    expect(await go(standIn(() => undefined, 124).run)).toMatchObject({ ok: false, why: expect.stringMatching(/ran out of time/) });
    expect(await go(standIn((f) => fs.writeFileSync(f, '{"schemaVersion":9}')).run)).toMatchObject({ ok: false, why: expect.stringMatching(/layout/) });
    expect(await go(async () => { throw new Error('boom'); })).toMatchObject({ ok: false, why: expect.stringMatching(/boom/) });
    const ac = new AbortController(); ac.abort();
    expect(await go(standIn(() => undefined, 130).run, ac.signal)).toEqual({ ok: false, why: 'Stopped.' });
    const partial = await go(standIn((f) => fs.writeFileSync(f, JSON.stringify({ ...RESULT, partial: true, partialReason: 'cost_ceiling' })), 2).run);
    expect(partial).toMatchObject({ ok: true, summary: { partial: true, partialReason: 'cost_ceiling' } });
    expect(fs.readdirSync(scratchRoot)).toEqual([]);
  });
});

describe('defaultRunClaude as a process group', () => {
  it('Stop ends the whole tree, and the answer comes only after it has ended', async () => {
    const { defaultRunClaude } = await import('../src/services/mods/index.js');
    const bin = path.join(root, 'bin'); fs.mkdirSync(bin);
    // A pretend claude that starts a grandchild and then waits: killing only the top process would leave the grandchild running.
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nsleep 300 &\necho $! > "${root}/grandchild.pid"\nwait\n`, { mode: 0o755 });
    const was = process.env.PATH; process.env.PATH = `${bin}:${was}`;
    try {
      const ac = new AbortController();
      const p = defaultRunClaude(['x'], { cwd: root, group: true, signal: ac.signal, timeoutMs: 60_000 });
      for (let i = 0; i < 100 && !fs.existsSync(path.join(root, 'grandchild.pid')); i++) await new Promise((r) => setTimeout(r, 20));
      const pid = Number(fs.readFileSync(path.join(root, 'grandchild.pid'), 'utf8').trim());
      expect(() => process.kill(pid, 0)).not.toThrow();
      ac.abort();
      const r = await p;
      expect(r.code).toBe(130);
      expect(await goneSoon(pid)).toBe(true); // gone by the time the answer came
    } finally { process.env.PATH = was; }
  });
  it('the time limit ends the tree too (code 124)', async () => {
    const { defaultRunClaude } = await import('../src/services/mods/index.js');
    const bin = path.join(root, 'bin2'); fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nsleep 300 &\necho $! > "${root}/g2.pid"\nwait\n`, { mode: 0o755 });
    const was = process.env.PATH; process.env.PATH = `${bin}:${was}`;
    try {
      const r = await defaultRunClaude(['x'], { cwd: root, group: true, timeoutMs: 300 });
      expect(r.code).toBe(124);
      const pid = Number(fs.readFileSync(path.join(root, 'g2.pid'), 'utf8').trim());
      expect(await goneSoon(pid)).toBe(true);
    } finally { process.env.PATH = was; }
  });
});

describe('a restart or an escapee cannot leave the tree running', () => {
  it('the exit handler is registered and kills a live group at once', async () => {
    const { defaultRunClaude, killLiveGroups } = await import('../src/services/mods/index.js');
    expect(process.listeners('exit')).toContain(killLiveGroups);
    const bin = path.join(root, 'bin3'); fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nsleep 300 &\necho $! > "${root}/g3.pid"\nwait\n`, { mode: 0o755 });
    const was = process.env.PATH; process.env.PATH = `${bin}:${was}`;
    try {
      const p = defaultRunClaude(['x'], { cwd: root, group: true, timeoutMs: 60_000 });
      for (let i = 0; i < 100 && !fs.existsSync(path.join(root, 'g3.pid')); i++) await new Promise((r) => setTimeout(r, 20));
      const pid = Number(fs.readFileSync(path.join(root, 'g3.pid'), 'utf8').trim());
      expect(() => process.kill(pid, 0)).not.toThrow();
      killLiveGroups(); // what the exit handler and shutdown() call
      await p;
      expect(await goneSoon(pid)).toBe(true);
    } finally { process.env.PATH = was; }
  });

  it('when a leftover that left the group still holds the pipe, the run still ends after the backstop', async () => {
    const { defaultRunClaude, KILL_TIMING } = await import('../src/services/mods/index.js');
    const saved = { ...KILL_TIMING };
    KILL_TIMING.sigkillAfterMs = 100; KILL_TIMING.backstopAfterMs = 300;
    const bin = path.join(root, 'bin4'); fs.mkdirSync(bin);
    // setsid puts the sleeper in a session and group of its own, holding the output pipe the run reads.
    // The escapee writes its pid from inside its own session, so the test's Stop never lands before setsid has run.
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nsetsid sh -c 'echo $$ > "${root}/g4.pid"; exec sleep 300' &\nsleep 300\n`, { mode: 0o755 });
    const was = process.env.PATH; process.env.PATH = `${bin}:${was}`;
    let escapee = 0;
    try {
      const ac = new AbortController();
      const p = defaultRunClaude(['x'], { cwd: root, group: true, signal: ac.signal, timeoutMs: 60_000 });
      const g4 = path.join(root, 'g4.pid');
      for (let i = 0; i < 250 && !(fs.existsSync(g4) && fs.readFileSync(g4, 'utf8').trim()); i++) await new Promise((r) => setTimeout(r, 20));
      escapee = Number(fs.readFileSync(path.join(root, 'g4.pid'), 'utf8').trim());
      const t0 = Date.now();
      ac.abort();
      const r = await p;
      expect(r.code).toBe(130);
      expect(r.leftover).toBe(true); // the tree could not be seen to end, and the answer says so
      expect(Date.now() - t0).toBeLessThan(3000);
    } finally {
      Object.assign(KILL_TIMING, saved);
      process.env.PATH = was;
      if (escapee) { try { process.kill(escapee, 'SIGKILL'); } catch { /* gone */ } }
    }
  });
});

describe('a stopped run with a partial result', () => {
  it('keeps the numbers and marks them unfinished', async () => {
    const root2 = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cweval2-')));
    try {
      const d = path.join(root2, 'plug'); fs.mkdirSync(path.join(d, '.claude-plugin'), { recursive: true });
      const ac = new AbortController(); ac.abort();
      const run: EvalRun = async (args) => { fs.writeFileSync(args[args.indexOf('--json') + 1]!, JSON.stringify(RESULT)); return { code: 130, stdout: '', stderr: '' }; };
      const r = await runEval({ sourceDir: d, cases: (validateCases([good()]) as { cases: EvalCase[] }).cases, runs: 1, maxCostUsd: 1, scratchRoot: path.join(root2, 's'), run, signal: ac.signal });
      expect(r).toMatchObject({ ok: true, summary: { partial: true, partialReason: 'stopped', meanDelta: 0.67 } });
      const t = await runEval({ sourceDir: d, cases: (validateCases([good()]) as { cases: EvalCase[] }).cases, runs: 1, maxCostUsd: 1, scratchRoot: path.join(root2, 's'), run: async () => { throw new Error(''); } });
      expect(t).toMatchObject({ ok: false, why: expect.stringMatching(/unknown error/) });
    } finally { fs.rmSync(root2, { recursive: true, force: true }); }
  });
});

describe('a run that is not a group still gets its SIGKILL', () => {
  it('a claude that ignores SIGTERM is gone shortly after the SIGKILL delay when it is cancelled', async () => {
    const { defaultRunClaude, KILL_TIMING } = await import('../src/services/mods/index.js');
    const saved = { ...KILL_TIMING }; KILL_TIMING.sigkillAfterMs = 200;
    const bin = path.join(root, 'bin5'); fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\ntrap '' TERM\necho $$ > "${root}/g5.pid"\nwhile :; do sleep 1; done\n`, { mode: 0o755 });
    const was = process.env.PATH; process.env.PATH = `${bin}:${was}`;
    let pid = 0;
    try {
      const ac = new AbortController();
      const p = defaultRunClaude(['x'], { cwd: root, signal: ac.signal, timeoutMs: 60_000 });
      for (let i = 0; i < 100 && !fs.existsSync(path.join(root, 'g5.pid')); i++) await new Promise((r) => setTimeout(r, 20));
      pid = Number(fs.readFileSync(path.join(root, 'g5.pid'), 'utf8').trim());
      ac.abort();
      expect((await p).code).toBe(130); // answered at once, as before
      expect(() => process.kill(pid, 0)).not.toThrow(); // still ignoring SIGTERM
      await new Promise((r) => setTimeout(r, 700));
      expect(await goneSoon(pid)).toBe(true); // the SIGKILL came
    } finally {
      Object.assign(KILL_TIMING, saved); process.env.PATH = was;
      if (pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    }
  });
});

describe('the run settles when the program ends, and a tree that did not end is a failure', () => {
  it('a claude that exits while its child still holds the pipes answers soon, and the child goes with it', async () => {
    const { defaultRunClaude, KILL_TIMING } = await import('../src/services/mods/index.js');
    const saved = { ...KILL_TIMING }; KILL_TIMING.exitGraceMs = 300;
    const bin = path.join(root, 'bin6'); fs.mkdirSync(bin);
    // Before the fix only 'close' settled the run, and the sleeper kept the pipes open until the time limit.
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nsleep 300 &\necho $! > "${root}/g6.pid"\nexit 0\n`, { mode: 0o755 });
    const was = process.env.PATH; process.env.PATH = `${bin}:${was}`;
    try {
      const t0 = Date.now();
      const r = await defaultRunClaude(['x'], { cwd: root, group: true, timeoutMs: 120_000 });
      expect(Date.now() - t0).toBeLessThan(20_000);
      expect(r.code).toBe(0);
      expect(r.leftover).toBeUndefined();
      const pid = Number(fs.readFileSync(path.join(root, 'g6.pid'), 'utf8').trim());
      expect(await goneSoon(pid)).toBe(true);
    } finally { Object.assign(KILL_TIMING, saved); process.env.PATH = was; }
  }, 60_000);

  it('a claude that exits leaving an escapee holding the pipes answers after the grace, marked as a leftover', async () => {
    const { defaultRunClaude, KILL_TIMING } = await import('../src/services/mods/index.js');
    const saved = { ...KILL_TIMING }; KILL_TIMING.exitGraceMs = 300;
    const bin = path.join(root, 'bin7'); fs.mkdirSync(bin);
    // The escapee writes its pid only once it is in a session of its own, and the stand-in exits only after that (else the
    // group's SIGKILL at exit can land before setsid has run, and there is no escapee to see).
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nsetsid sh -c 'echo $$ > "${root}/g7.pid"; exec sleep 300' &\nwhile [ ! -s "${root}/g7.pid" ]; do sleep 0.05; done\nexit 0\n`, { mode: 0o755 });
    const was = process.env.PATH; process.env.PATH = `${bin}:${was}`;
    let escapee = 0;
    try {
      const t0 = Date.now();
      const r = await defaultRunClaude(['x'], { cwd: root, group: true, timeoutMs: 120_000 });
      escapee = Number(fs.readFileSync(path.join(root, 'g7.pid'), 'utf8').trim());
      expect(Date.now() - t0).toBeLessThan(20_000);
      expect(r.leftover).toBe(true);
    } finally {
      Object.assign(KILL_TIMING, saved); process.env.PATH = was;
      if (escapee) { try { process.kill(escapee, 'SIGKILL'); } catch { /* gone */ } }
    }
  }, 60_000);

  it('runEval reports a leftover as a failure even with a good result file, and passes the scratch folder as the sandbox', async () => {
    const d = plugin(); const scratchRoot = path.join(root, 'scratch');
    const seen: Array<{ work?: string; cwd: string }> = [];
    const run: EvalRun = async (args, o) => { seen.push({ ...(o.sandbox ? { work: o.sandbox.work } : {}), cwd: o.cwd }); fs.writeFileSync(args[args.indexOf('--json') + 1]!, JSON.stringify(RESULT)); return { code: 0, stdout: '', stderr: '', leftover: true }; };
    const r = await runEval({ sourceDir: d, cases: (validateCases([good()]) as { cases: EvalCase[] }).cases, runs: 1, maxCostUsd: 1, scratchRoot, run });
    expect(r).toMatchObject({ ok: false, why: expect.stringMatching(/still running/) });
    expect(seen[0]!.work!.startsWith(scratchRoot + path.sep)).toBe(true);
    expect(seen[0]!.cwd.startsWith(seen[0]!.work! + path.sep)).toBe(true);
  });
});

describe('the command line is checked before it runs', () => {
  it('the one fixed shape passes; any widening flag is refused', () => {
    const a = evalArgs('/s/copy', '/s/r.json', { runs: 1, maxCostUsd: 1 });
    expect(argsProblem(a)).toBeNull();
    for (const f of FORBIDDEN_FLAGS) {
      expect(argsProblem([...a, f, 'Bash'])).toMatch(/never gets/);
      expect(argsProblem([...a, `${f}=Bash`])).toMatch(/never gets/);
    }
    expect(argsProblem(['plugin', 'install', 'x'])).toMatch(/not `claude plugin eval`/);
    expect(argsProblem(a.filter((x) => x !== '--no-publish'))).toMatch(/fixed options/);
    // The allowlist a case gets is exactly the skill tool.
    expect([...ALLOWED_TOOLS]).toEqual(['Skill']);
  });
});

describe('the hold and the lock on real runs (lib/evalHold.ts)', () => {
  it('runEval itself fails closed while the hold is there: nothing is copied and nothing runs', async () => {
    setEvalHeldForTests(null);
    let ran = false;
    const src = plugin();
    const scratchRoot = path.join(root, 'scratch');
    const r = await runEval({ sourceDir: src, cases: [good()].map((c) => (validateCases([c]) as { cases: EvalCase[] }).cases[0]!), runs: 1, maxCostUsd: 1, scratchRoot, run: async () => { ran = true; return { code: 0, stdout: '', stderr: '' }; } });
    expect(r).toEqual({ ok: false, why: EVAL_HELD_WHY });
    expect(ran).toBe(false);
    expect(fs.existsSync(scratchRoot)).toBe(false);
  });
  it('the test switch refuses to work outside a test run', () => {
    const was = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try { expect(() => setEvalHeldForTests(false)).toThrow(/tests only/); } finally { process.env.NODE_ENV = was; }
  });
  it('one real eval at a time: a second taker is refused until the first gives it back, and giving back twice is harmless', () => {
    const a = takeEvalLock('mods')!;
    expect(evalLockHolder()).toBe('mods');
    expect(takeEvalLock('course')).toBeNull();
    a(); a();
    const b = takeEvalLock('course')!;
    expect(b).not.toBeNull();
    a(); // a stale release must not free b's lock
    expect(takeEvalLock('mods')).toBeNull();
    b();
    expect(evalLockHolder()).toBeNull();
  });
});
