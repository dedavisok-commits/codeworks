import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkHandoff } from '../src/features/handoff-check/check.js';
import { FIX_START, FIX_WINDOW_MS, fixMessage } from '../src/features/handoff-check/words.js';
import { readHeadInfo } from '../src/routes/handoffs.js';
import { checkHolds, checkOf } from '../src/features/handoff-check/hold.js';
import { feature } from '../src/features/handoff-check/index.js';
import { HandoffFresh, stopHandoffFresh } from '../src/services/handoffFresh.js';
import { clearTyped } from '../src/services/typing.js';
import { sessionLocks } from '../src/services/sessionLocks.js';
import type { Typist } from '../src/services/submit.js';
import { makeCtx, type TestCtx } from './testctx.js';

// The cold-start check of a handoff: a free reading of the file for a goal, a state, next steps and the files and commands it
// names, before "Continue here, fresh" clears the session.   cd server && NODE_ENV=test npx vitest run test/handoffCheck.test.ts
const flags = vi.hoisted(() => ({ on: true }));
vi.mock('../src/features/loader.js', async (orig) => ({ ...(await orig<typeof import('../src/features/loader.js')>()), featureOn: (id: string) => id === 'handoff-check' && flags.on }));

const GOOD = `# Handoff

## Goal
Build the report page so the owner can see the weekly totals, as asked on Monday.

## What is done
- Added \`src/report.ts\` and its test, committed as abc1234.
- Tests: \`npm run test\` passes.

## In progress
The chart still uses fake data; uncommitted in \`src/chart.ts\`.

## Next steps
- [ ] Wire the chart to \`src/report.ts\`
- [ ] Run \`npm run build\` and fix the warnings
- [ ] Ask the owner about the colours

Decisions: no new libraries.
`;

function probe(folder: string, files: string[], extra: Partial<Parameters<typeof checkHandoff>[1]> = {}) {
  return { folder, kind: (p: string) => (files.includes(path.relative(folder, p)) ? ('file' as const) : null), onPath: (n: string) => ['npm', 'git', 'node'].includes(n), scripts: () => ['test', 'build'], ...extra };
}

describe('the checker', () => {
  it('a good handoff passes with nothing in the way', () => {
    const f = checkHandoff(GOOD, probe('/proj', ['src/report.ts', 'src/chart.ts']));
    expect(f).toEqual({ blocks: [], warns: [] });
  });

  it('holds on an empty file, a few lines, a pasted error, no goal and no next steps', () => {
    expect(checkHandoff('  \n\n', probe('/proj', [])).blocks).toEqual(['the file is empty']);
    expect(checkHandoff('done. see you.', probe('/proj', [])).blocks[0]).toMatch(/too short/);
    expect(checkHandoff('API Error: 529 overloaded\n' + 'x\n'.repeat(3), probe('/proj', [])).blocks.join(' ')).toMatch(/pasted error|too short/);
    const noGoal = checkHandoff(GOOD.replace('## Goal', '## Background notes').replace(/Build the report page[^\n]*/, 'Some words about the page that are long enough to count here.'), probe('/proj', ['src/report.ts', 'src/chart.ts']));
    expect(noGoal.blocks).toEqual(['no goal found (a heading or a line like "Goal:")']);
    const noNext = checkHandoff(GOOD.replace('## Next steps', '## Notes'), probe('/proj', ['src/report.ts', 'src/chart.ts']));
    expect(noNext.blocks.join(' ')).toMatch(/no next steps found/);
  });

  it('matches on meaning, not exact headings: labelled lines and bold labels count', () => {
    const t = '**Objective**: finish the importer so the data loads.\n\n**Status**: parser done, tests pass, loader half written.\n\n**What is left**\n- write the loader\n- run the importer on the sample file\n- tell the owner it loads\n\nMore detail here to make the file long enough to be a real handoff for a session.';
    expect(checkHandoff(t, probe('/proj', []))).toEqual({ blocks: [], warns: [] });
    const oneLine = 'Goal: ship the importer this week.\nState: parser done.\nNext steps: write the loader, run the sample, tell the owner it loads.\n' + 'Some more words that make it long enough.\n'.repeat(3);
    expect(checkHandoff(oneLine, probe('/proj', [])).blocks).toEqual([]);
  });

  it('a missing state or empty next steps only warn', () => {
    const t = '# Handoff\n## Goal\nFinish the importer for the weekly load of data.\n## Next steps\nsee the code, it is obvious what is left to do here.\nMore words to be long enough for the check to pass the size rule, which wants a couple of hundred characters at least.';
    const f = checkHandoff(t, probe('/proj', []));
    expect(f.blocks).toEqual([]);
    expect(f.warns.join(' ')).toMatch(/no state found/);
    expect(f.warns.join(' ')).toMatch(/no list items/);
  });

  it('a named file that is not there only warns; one outside the folder is not checked and never opened', () => {
    const calls: string[] = [];
    const text = GOOD + '\nAlso `src/missing.ts`, `/etc/hosts`, `../other/x.md` and `~/notes.txt`.\n';
    const f = checkHandoff(text, probe('/proj', ['src/report.ts', 'src/chart.ts'], { kind: (p: string) => { calls.push(p); return p.endsWith('report.ts') || p.endsWith('chart.ts') ? 'file' : null; } }));
    expect(f.blocks).toEqual([]);
    expect(f.warns.join('\n')).toMatch(/src\/missing\.ts.*not in the folder/);
    expect(f.warns.join('\n')).toMatch(/3 named paths are outside the folder and not checked/);
    expect(calls.every((c) => c.startsWith('/proj/'))).toBe(true); // nothing outside the folder was even statted
  });

  it('a link is a link: it is found by lstat and never followed', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwhc-'));
    try {
      fs.mkdirSync(path.join(dir, 'src'));
      fs.symlinkSync('/etc/hosts', path.join(dir, 'src', 'report.ts'));
      const f = checkHandoff(GOOD, { folder: dir, onPath: () => true, scripts: () => ['test', 'build'] });
      // the link exists as a name (lstat), and nothing read through it
      expect(f.warns.join(' ')).not.toMatch(/src\/report\.ts/);
      expect(f.warns.join(' ')).toMatch(/src\/chart\.ts/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('a link in the middle of a named path is never walked through: it is "not checked", not found-or-missing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwhl-'));
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cwho-'));
    try {
      fs.mkdirSync(path.join(dir, 'src'));
      fs.writeFileSync(path.join(out, 'secret.ts'), 'x');
      fs.symlinkSync(out, path.join(dir, 'via'));
      fs.writeFileSync(path.join(dir, 'src', 'report.ts'), 'x');
      const f = checkHandoff(GOOD + '\nAlso `via/secret.ts`, `via/nothing.ts` and `src/report.ts/deeper.ts`.\n', { folder: dir, onPath: () => true, scripts: () => ['test', 'build'] });
      // they are inside the folder: said as stopped on the way, never as "outside the folder"
      expect(f.warns.join('\n')).toMatch(/3 named paths pass through a link or a file on the way and are not checked/);
      expect(f.warns.join('\n')).not.toMatch(/outside the folder/);
      expect(f.warns.join('\n')).not.toMatch(/via\//);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(out, { recursive: true, force: true }); }
  });

  it('in a session folder that is home or the top of the disk, an absolute name is not treated as inside it', () => {
    const calls: string[] = [];
    const f = checkHandoff(GOOD + '\nSee `/etc/hosts` and `/usr/bin/env`.\n', { folder: os.homedir(), kind: (p: string) => { calls.push(p); return 'file'; }, onPath: () => true, scripts: () => ['test', 'build'] });
    expect(f.warns.join('\n')).toMatch(/2 named paths are outside the folder and not checked/);
    expect(calls.some((c) => c.includes('/etc/') || c.includes('/usr/'))).toBe(false);
    expect(checkHandoff(GOOD + '\n`/etc/hosts`\n', { folder: '/', kind: () => 'file', onPath: () => true, scripts: () => [] }).warns.join()).toMatch(/not checked/);
  });

  it('package.json is read through a handle that refuses a link', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwhp-'));
    try {
      fs.writeFileSync(path.join(dir, 'real.json'), JSON.stringify({ scripts: { build: 'x' } }));
      fs.symlinkSync(path.join(dir, 'real.json'), path.join(dir, 'package.json'));
      const f = checkHandoff(GOOD + '\nRun `npm run deploy`.\n', { folder: dir, onPath: () => true });
      expect(f.warns.join('\n')).not.toMatch(/no such script/); // the link was not read, so no claim was made
      fs.rmSync(path.join(dir, 'package.json'));
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { build: 'x' } }));
      expect(checkHandoff(GOOD + '\nRun `npm run deploy`.\n', { folder: dir, onPath: () => true }).warns.join('\n')).toMatch(/no such script/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('commands: the first word is looked up on PATH, npm run against package.json; nothing is run', () => {
    const text = GOOD + '\n```sh\n$ npm run deploy\nmystery-tool --flag\n./scripts/gone.sh\ncd src\n```\nand `git status`.\n';
    const f = checkHandoff(text, probe('/proj', ['src/report.ts', 'src/chart.ts']));
    expect(f.blocks).toEqual([]);
    expect(f.warns.join('\n')).toMatch(/npm run deploy.*no such script/);
    expect(f.warns.join('\n')).toMatch(/`mystery-tool`.*not found/);
    expect(f.warns.join('\n')).toMatch(/`\.\/scripts\/gone\.sh`.*not found/);
    expect(f.warns.join('\n')).not.toMatch(/`cd`|`git`/);
  });

  it('only shell code blocks (or untagged ones) are read for commands: a code example names no programs', () => {
    const text = GOOD + '\n```ts\nconst x = load();\nimport fs from "node:fs";\n```\n```python\ndef run():\n    return 1\n```\n```bash\nmystery-tool --flag\n```\n';
    const f = checkHandoff(text, probe('/proj', ['src/report.ts', 'src/chart.ts']));
    const w = f.warns.join('\n');
    expect(w).toMatch(/`mystery-tool`.*not found/);
    expect(w).not.toMatch(/`const`|`import`|`def`|`return`/);
  });

  it('control characters are cleaned from what it repeats', () => {
    const f = checkHandoff(GOOD + '\nSee `src/ev\u0007il\u001b[31m.ts`.\n', probe('/proj', ['src/report.ts', 'src/chart.ts']));
    expect(f.warns.join('')).not.toMatch(/[\u0000-\u001f]/);
  });

  it('a 1 MB file is checked in a fraction of a second (text is cut, patterns are bounded)', () => {
    const big = (GOOD + '\n').repeat(Math.ceil(1_000_000 / GOOD.length)) + '`' + 'a'.repeat(200_000) + '\n' + '- ['.repeat(100_000);
    const t0 = Date.now();
    checkHandoff(big, probe('/proj', []));
    expect(Date.now() - t0).toBeLessThan(2000);
    const longLine = 'x'.repeat(1_000_000);
    const t1 = Date.now();
    checkHandoff(longLine, probe('/proj', []));
    expect(Date.now() - t1).toBeLessThan(1000);
  });
});

describe('the hold in the fresh clear', () => {
  let t: TestCtx;
  let dir: string;
  let clock: number;
  let n = 0;
  class Term implements Typist {
    text = ''; submitted: string[] = [];
    async screen() { const r = '─'.repeat(40); return `out\n${r}\n❯ ${this.text}\n${r}\n  ? for shortcuts`; }
    async paste(_i: string, x: string) { this.text += x; }
    async sendKeys(_i: string, keys: string[]) { if (keys.includes('Enter')) { this.submitted.push(this.text); this.text = ''; } }
  }
  const BAD = '# Handoff\n## Goal\nFinish the importer for the weekly load of data from the sample file.\n## State\nParser done.\nMore words here so that the file is long enough to count as a file.\n';
  beforeEach(() => {
    flags.on = true;
    t = makeCtx(); clock = Date.now(); clearTyped(); sessionLocks.clear();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwhold-'));
    fs.mkdirSync(path.join(dir, '.codeworks'));
  });
  afterEach(async () => { vi.restoreAllMocks(); stopHandoffFresh(t.ctx); await t.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); });

  function make(content: string, mode: 'fresh' | 'new' = 'fresh') {
    const id = crypto.randomUUID();
    const tmux = `cw-demo-${++n}`;
    t.ctx.sessions.ingest({ ts: clock, session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: 's', payload: { hook_event_name: 'session_start', cwd: dir } });
    (t.ctx.sessions as unknown as { tmuxMap: Record<string, string> }).tmuxMap[tmux] = id;
    const file = path.join(dir, '.codeworks', 'handoff-2026-10-18-1000.md');
    fs.writeFileSync(file, content);
    const v = t.ctx.sessions.get(id)!;
    Object.assign(v, { tmux, cwd: dir, status: 'idle', turnEndedAt: clock + 10_000, taskFile: path.join(dir, '.codeworks', 'task-x.md') });
    t.ctx.sessions.setHandoff(id, { file, askedAt: clock - 120_000, writtenAt: clock + 5_000, mode });
    return { id, tmux, file };
  }
  const runner = (term: Term) => new HandoffFresh(t.ctx, { now: () => clock + 60_000, termOf: () => term, sleep: async (ms) => { clock += ms; }, pollMs: 500 });

  it('a bad file holds the clear and says why on the record; nothing is typed', async () => {
    const s = make(BAD);
    const term = new Term();
    expect(await runner(term).check()).toBe(0);
    expect(term.submitted).toEqual([]);
    const c = t.ctx.sessions.get(s.id)!.handoff!.check!;
    expect(c.blocks.join(' ')).toMatch(/no next steps found/);
    expect(c.mtime).toBeGreaterThan(0);
  });

  it('once the file is fixed it is checked again and the clear goes ahead', async () => {
    const s = make(BAD);
    const term = new Term();
    const r = runner(term);
    expect(await r.check()).toBe(0);
    fs.writeFileSync(s.file, BAD + '## Next steps\n- [ ] write the loader\n- [ ] run it on the sample\n');
    const future = new Date(Date.now() + 5000); fs.utimesSync(s.file, future, future); // a changed time, as a real write has
    expect(await r.check()).toBe(1);
    expect(term.submitted[0]).toBe('/clear');
    expect(t.ctx.sessions.get(s.id)?.handoff?.check?.blocks ?? []).toEqual([]);
  });

  it('Clear anyway lets it go; a changed file takes the override away', async () => {
    const s = make(BAD);
    const c = checkOf(t.ctx, t.ctx.sessions.get(s.id)!)!;
    t.ctx.sessions.setHandoff(s.id, { ...t.ctx.sessions.get(s.id)!.handoff!, check: { ...c, override: true } });
    expect(checkHolds(t.ctx, t.ctx.sessions.get(s.id)!)).toBe(false);
    fs.writeFileSync(s.file, BAD + 'one more line of words\n');
    const later = new Date(Date.now() + 9000); fs.utimesSync(s.file, later, later);
    expect(checkHolds(t.ctx, t.ctx.sessions.get(s.id)!)).toBe(true); // checked again: the override was for the old file
  });

  it('the mode that starts a new session only gets the findings, and a good file holds nothing', async () => {
    const s = make(BAD, 'new');
    expect(checkOf(t.ctx, t.ctx.sessions.get(s.id)!)!.blocks.length).toBeGreaterThan(0);
    const g = make(GOOD.replace('`src/report.ts`', 'the report').replace('`src/chart.ts`', 'the chart'));
    expect(checkHolds(t.ctx, t.ctx.sessions.get(g.id)!)).toBe(false);
  });

  it('a hard link and a plain non-file are held', async () => {
    const h = make(BAD);
    fs.linkSync(h.file, path.join(dir, 'second-name.md'));
    expect(checkOf(t.ctx, t.ctx.sessions.get(h.id)!)!.blocks[0]).toMatch(/second name/);
    expect(readHeadInfo(path.join(dir, '.codeworks'), 100)).toMatchObject({ why: 'not-file' });
    expect(readHeadInfo(path.join(dir, 'missing'), 100)).toMatchObject({ why: 'gone' });
  });

  it('a handoff file that vanishes is a finding, once, and holds a fresh clear', async () => {
    const s = make(BAD);
    expect(checkOf(t.ctx, t.ctx.sessions.get(s.id)!)!.blocks[0]).not.toMatch(/gone/);
    fs.rmSync(s.file);
    const c = checkOf(t.ctx, t.ctx.sessions.get(s.id)!)!;
    expect(c.blocks).toEqual(['the handoff file is gone']);
    expect(checkOf(t.ctx, t.ctx.sessions.get(s.id)!)!.at).toBe(c.at); // not rewritten at every look
    expect(checkHolds(t.ctx, t.ctx.sessions.get(s.id)!)).toBe(true);
  });

  it('a file that cannot be looked at is not called "gone": only ENOENT is gone', async () => {
    const s = make(BAD);
    const blocker = path.join(dir, 'a-plain-file');
    fs.writeFileSync(blocker, 'x');
    t.ctx.sessions.setHandoff(s.id, { ...t.ctx.sessions.get(s.id)!.handoff!, file: path.join(blocker, 'handoff-x.md') }); // a file's "child": ENOTDIR
    expect(checkOf(t.ctx, t.ctx.sessions.get(s.id)!)!.blocks).toEqual(['the handoff file could not be read']);
    t.ctx.sessions.setHandoff(s.id, { ...t.ctx.sessions.get(s.id)!.handoff!, file: path.join(dir, '.codeworks', 'handoff-nothing.md'), check: undefined });
    expect(checkOf(t.ctx, t.ctx.sessions.get(s.id)!)!.blocks).toEqual(['the handoff file is gone']);
  });

  it('Ask Claude to fix it does not call the fresh clear off: the fix prompt and the Stop that ends it are CodeWorks\' own, the rest still count', async () => {
    const prove = async (o: { words?: string; fixAt?: number | null; promptAt?: number; extraStop?: boolean; personPrompt?: boolean }) => {
      const s = make(BAD);
      const base = clock;
      const v = t.ctx.sessions.get(s.id)!;
      const ev = (kind: string, ts: number, payload: Record<string, unknown> = {}) => t.ctx.sessions.ingest({ ts, session_id: s.id, project: 'demo', agent: 'main', kind, summary: kind, payload: { hook_event_name: kind, ...payload } });
      ev('stop', base + 10_000, { stop_hook_active: false }); // the handoff turn ends
      const c = checkOf(t.ctx, v)!;
      const fixAt = o.fixAt === null ? undefined : o.fixAt ?? base + 20_000;
      if (fixAt !== undefined) t.ctx.sessions.setHandoff(s.id, { ...t.ctx.sessions.get(s.id)!.handoff!, check: { ...c, fixAts: [fixAt] } });
      ev('prompt', o.promptAt ?? base + 21_000, { prompt: o.words ?? fixMessage(s.file, c.blocks, c.warns) });
      if (o.personPrompt) ev('prompt', base + 25_000, { prompt: 'and also do this other thing' });
      fs.writeFileSync(s.file, BAD + '## Next steps\n- [ ] write the loader\n- [ ] run it on the sample\n');
      const later = new Date(Date.now() + 5000); fs.utimesSync(s.file, later, later);
      ev('stop', base + 30_000, { stop_hook_active: false }); // the fix turn ends
      if (o.extraStop) ev('stop', base + 40_000, { stop_hook_active: false }); // a turn nobody started
      Object.assign(t.ctx.sessions.get(s.id)!, { status: 'idle', turnEndedAt: base + (o.extraStop ? 40_000 : 30_000) });
      const term = new Term();
      const n = await runner(term).check();
      return { n, term, v: t.ctx.sessions.get(s.id)! };
    };
    const ok = await prove({});
    expect(ok.n).toBe(1);
    expect(ok.term.submitted[0]).toBe('/clear');
    expect(ok.v.handoff?.fresh?.state).not.toBe('failed');
    for (const bad of [
      { words: 'please also rename the files' },                       // the person's own words
      { fixAt: null },                                                  // the fix words, but no press was recorded
      { promptAt: clock + 20_000 + FIX_WINDOW_MS + 60_000 },            // the fix words, long after the press
      { personPrompt: true },                                           // the person said something more
      { extraStop: true },                                              // a turn nobody started, after the fix turn
    ]) {
      const r = await prove(bad);
      expect(r.n, JSON.stringify(bad)).toBe(0);
      expect(r.term.submitted, JSON.stringify(bad)).toEqual([]);
      expect(r.v.handoff?.fresh?.state, JSON.stringify(bad)).toBe('failed');
    }
    expect(fixMessage('/f.md', ['x'], ['y']).startsWith(FIX_START)).toBe(true);
    expect(fixMessage('/f`.md', ['x'], []).split('\n')[0]).not.toMatch(/`.*`.*`/); // a backtick in the path can't break out
  });

  it('a file that cannot be read safely (a link) is held with that reason; off, nothing is checked or held', async () => {
    const s = make(BAD);
    fs.rmSync(s.file);
    fs.writeFileSync(path.join(dir, 'real.md'), BAD);
    fs.symlinkSync(path.join(dir, 'real.md'), s.file);
    expect(checkOf(t.ctx, t.ctx.sessions.get(s.id)!)!.blocks[0]).toMatch(/could not be read safely/);
    flags.on = false;
    expect(checkHolds(t.ctx, t.ctx.sessions.get(s.id)!)).toBe(false);
    expect(checkOf(t.ctx, t.ctx.sessions.get(s.id)!)).toBeNull();
  });

  it('is declared: Sessions and cost, both editions, on by default (it never refuses, Clear anyway stays)', () => {
    expect(feature).toMatchObject({ id: 'handoff-check', group: 'sess', edition: 'both', defaultOn: { home: true, clean: true }, idea: 34 });
  });
});
