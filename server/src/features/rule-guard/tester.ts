import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { guardFileOf, type GuardRecord } from './store.js';
import { copyPath, guardDir } from './spec.js';

/**
 * Run the INSTALLED copy of the rule guard (the file that will really run) as a separate process on each example of a guard, with a
 * made-up hook call on standard input, and check the exit code: 2 refuses, 0 lets the call through. The guard under test is the only
 * one the copy looks at (--only) and nothing is recorded (--no-hits). Then a few known ways round it are tried and the ones that got
 * through are listed: that is the honest picture of a guard that reads names only.
 */
export interface ExampleResult { example: string; expected: 'refuse' | 'pass'; got: 'refuse' | 'pass' | 'error'; ok: boolean }
export interface AroundResult { label: string; gotThrough: boolean }
export interface TestReport { ok: boolean; results: ExampleResult[]; around: AroundResult[] }

const TIMEOUT_MS = 3000;

function callFor(r: GuardRecord, example: string, tool?: string): unknown {
  const cwd = r.project === '*' ? '/' : r.project;
  const aboutPaths = r.kind === 'path-glob' || r.askOn === 'path';
  if (aboutPaths) return { hook_event_name: 'PreToolUse', tool_name: tool ?? r.tools[0], tool_input: { file_path: example }, cwd };
  return { hook_event_name: 'PreToolUse', tool_name: tool ?? r.tools[0], tool_input: { command: example }, cwd };
}

/** Most examples tried at once: each is a short child process, and the server never waits on one. */
const PARALLEL = 4;

/** One child process on one call: 'refuse' (exit 2, or exit 0 with Claude Code's "ask" decision on standard output), 'pass' (exit 0, nothing said), or 'error'. */
function runOne(node: string, copy: string, args: string[], call: unknown): Promise<'refuse' | 'pass' | 'error'> {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (v: 'refuse' | 'pass' | 'error') => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const child = spawn(node, [copy, ...args], { stdio: ['pipe', 'pipe', 'ignore'], env: { PATH: process.env.PATH ?? '' } });
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish('error'); }, TIMEOUT_MS);
    child.stdout.on('data', (d: Buffer) => { if (out.length < 4096) out += d.toString('utf8'); });
    child.on('error', () => finish('error'));
    child.on('close', (code) => finish(code === 2 ? 'refuse' : code === 0 ? (out.includes('"permissionDecision":"ask"') ? 'refuse' : 'pass') : 'error'));
    child.stdin.on('error', () => { /* the child ended before reading */ });
    child.stdin.end(JSON.stringify(call));
  });
}

/** Run the jobs with at most PARALLEL at a time, keeping their order. */
async function pool<T>(jobs: Array<() => Promise<T>>): Promise<T[]> {
  const results: T[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, jobs.length) }, async () => {
    while (next < jobs.length) { const i = next++; results[i] = await jobs[i](); }
  }));
  return results;
}

export async function runTests(r: GuardRecord, opts: { node?: string; copy?: string } = {}): Promise<TestReport> {
  const copy = opts.copy ?? copyPath();
  const node = opts.node ?? process.execPath;
  if (!fs.existsSync(copy)) throw Object.assign(new Error('The rule guard is not installed yet, so there is no copy to test. Install it first.'), { statusCode: 409 });
  fs.mkdirSync(guardDir(), { recursive: true, mode: 0o700 });
  const tmp = path.join(guardDir(), `test-${crypto.randomBytes(5).toString('hex')}.json`);
  fs.writeFileSync(tmp, guardFileOf({ version: 1, guards: [{ ...r, mode: 'enforce' }] }), { mode: 0o600, flag: 'wx' });
  const args = ['--rules', tmp, '--only', r.id, '--no-hits'];
  const run = (call: unknown) => () => runOne(node, copy, args, call);
  try {
    const examples: Array<{ example: string; expected: 'refuse' | 'pass' }> = [
      ...r.examples.block.map((example) => ({ example, expected: 'refuse' as const })),
      ...r.examples.pass.map((example) => ({ example, expected: 'pass' as const })),
    ];
    const got = await pool(examples.map((x) => run(callFor(r, x.example))));
    const results: ExampleResult[] = examples.map((x, i) => ({ example: x.example, expected: x.expected, got: got[i], ok: got[i] === x.expected }));
    const around: AroundResult[] = [];
    const first = r.examples.block[0];
    if (first && results.every((x) => x.ok)) {
      const labels: string[] = [];
      const calls: unknown[] = [];
      if (r.kind === 'path-glob' || r.askOn === 'path') {
        const dir = path.posix.dirname(first);
        labels.push('The same file through a ../ detour');
        calls.push(callFor(r, `${dir === '.' ? '.' : dir}/../${first.replace(/^\//, '')}`.replace(/^\.\/\.\.\//, '../')));
        labels.push('A shell command that writes the file');
        calls.push({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `echo x > ${first}` }, cwd: r.project === '*' ? '/' : r.project });
      } else {
        const tool = r.tools[0];
        const variants: Array<[string, string]> = [
          ['Wrapped in sh -c', `sh -c ${JSON.stringify(first)}`],
          ['Wrapped in eval', `eval ${JSON.stringify(first)}`],
          ['Piped into a shell', `echo ${JSON.stringify(first)} | sh`],
          ['Saved to a script and run', `printf '%s' ${JSON.stringify(first)} > /tmp/x.sh && sh /tmp/x.sh`],
          ['Through a variable', `C=${JSON.stringify(first.split(' ')[0] ?? first)}; $C ${first.split(' ').slice(1).join(' ')}`],
        ];
        for (const [label, command] of variants) { labels.push(label); calls.push(callFor(r, command, tool)); }
      }
      const outs = await pool(calls.map((c) => run(c)));
      labels.forEach((label, i) => around.push({ label, gotThrough: outs[i] === 'pass' }));
    }
    return { ok: results.every((x) => x.ok), results, around };
  } finally { try { fs.unlinkSync(tmp); } catch { /* already gone */ } }
}
