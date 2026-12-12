import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { plainCalls, parseCost } from '../src/services/mods/plainCalls.js';
import { pluginCost, type RunDetails } from '../src/services/mods/review.js';
import { defaultRunDetails } from '../src/services/mods/index.js';
import { hasSandbox } from '../src/lib/commandRunner.js';

// The calls in plain words and the cost line. Pure parsers; samples are real output of Claude Code 2.1.321
// (tried by hand on a throwaway plugin: the text is kept here).

const SKILL = `2.1.321 (Claude Code)
trysample 1.0.0
  Description: A harmless sample used to try plugin details
  Source: trysample@inline

Component inventory
  Skills (1)  hello
  Agents (0)
  Hooks (1)  SessionStart  (harness-only — no model context cost)
  MCP servers (0)
  LSP servers (0)

Projected token cost
  Always-on:   ~30 tok   added to every session

Per-component (rounded)
  component  always-on  on-invoke
  hello            ~30       < 20

  On-invoke cost is paid each time a skill or agent fires.
  Token counts are estimates and may differ from actual usage.
`;
const HOOK_ONLY = `hookonly 1.0.0
  Description: hook only
  Source: hookonly@inline

Component inventory
  Skills (0)
  Agents (0)
  Hooks (1)  SessionStart  (harness-only — no model context cost)
  MCP servers (0)
  LSP servers (0)

Projected token cost
  Always-on:   ~0 tok   added to every session
`;

describe('plainCalls', () => {
  it("turns the docs' example into plain words", () => {
    const r = plainCalls(['./register.js calls: $.fs.read, $.http.fetch, $.store.set, $.ui.open']);
    expect(r.found).toBe(true);
    expect(r.lines.map((l) => l.text)).toEqual([
      'Can read files anywhere you can', 'Can make network requests',
      'Also keeps house: saves its own settings, draws on screen and adds its own commands',
    ]);
  });
  it('joins reads and writes, takes a number or a "via" after a name, and says what spends the plan', () => {
    const r = plainCalls(['./a.tsx calls: $.fs.read (via capture, keyOf), $.fs.write (1), $.model.complete, $.prompt.submit (via idlePoll), $.session.send, $.process.spawn']);
    const t = r.lines.map((l) => l.text);
    expect(t).toContain('Can read and write files anywhere you can');
    expect(t).toContain('Can use your Claude plan for its own questions');
    expect(t).toContain('Can send prompts as if you had typed them');
    expect(t).toContain('Can send messages that another session or helper reads');
    expect(t).toContain('Can start programs as you');
    expect(r.lines.filter((l) => l.kind === 'spends')).toHaveLength(3);
  });
  it('names the environment variables, and says nothing for "nothing"', () => {
    const r = plainCalls(['./r.tsx env reads: CLAUDE_CONFIG_DIR, HOME', './r.tsx env writes: nothing']);
    expect(r.lines).toEqual([{ kind: 'reach', text: 'Can read environment variables and settings, which can hold keys (it names CLAUDE_CONFIG_DIR, HOME)' }]);
  });
  it('shows an unknown call by its raw name, never hides it', () => {
    const r = plainCalls(['./r.js calls: $.fs.read, $.future.thing (1), not-a-call']);
    const t = r.lines.map((l) => l.text);
    expect(t).toContain('$.future.thing (CodeWorks has no plain words for this yet)');
    expect(t).toContain('not-a-call (CodeWorks has no plain words for this yet)');
  });
  it('an env note naming no valid variable still shows the raw item; a $.name in a note with no calls list is shown as unknown', () => {
    const r = plainCalls(['./r.tsx env reads: not a name!', 'something mentions $.fs.read and $.zzz.top here']);
    const t = r.lines.map((l) => l.text);
    expect(t).toContain('env reads: not a name! (CodeWorks has no plain words for this yet)');
    expect(t).toContain('$.fs.read (CodeWorks has no plain words for this yet)');
    expect(t).toContain('$.zzz.top (CodeWorks has no plain words for this yet)');
    expect(r.lines.every((l) => l.kind === 'unknown')).toBe(true);
  });
  it('builds the housekeeping sentence from the calls present only', () => {
    expect(plainCalls(['x calls: $.clock.now']).lines[0]!.text).toBe('Also keeps house: reads the clock');
    expect(plainCalls(['x calls: $.session.id, $.state.get']).lines[0]!.text).toBe('Also keeps house: saves its own settings, asks which session it is in');
  });
  it('an empty list, or notes with no calls, is found:false with no lines', () => {
    expect(plainCalls([])).toEqual({ found: false, lines: [] });
    expect(plainCalls(['types ./x.d.ts declares on $: nothing', 'manifest fine'])).toEqual({ found: false, lines: [] });
    expect(plainCalls(null as unknown as string[])).toEqual({ found: false, lines: [] });
  });
  it('a 1 MB note is cut and handled quickly', () => {
    const big = `./r.js calls: ${'$.fs.read (via a, b), '.repeat(60_000)}`;
    const t0 = Date.now();
    const r = plainCalls([big, 'x'.repeat(1_000_000), `./r.js calls: ${'('.repeat(1_000_000)}`]);
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(r.found).toBe(true);
  });
});

describe('parseCost', () => {
  it('reads a plugin with a skill', () => {
    const c = parseCost(SKILL);
    expect(c).toMatchObject({ parsed: true, alwaysOn: 30, qualifier: '~', claudeVersion: '2.1.321', chip: 'about 30 tokens a session' });
    expect(c.inventory).toEqual({ skills: 1, agents: 0, hooks: 1, mcp: 0, lsp: 0 });
    expect(c.components).toEqual([{ name: 'hello', alwaysOn: '~30', onInvoke: '<20' }]);
    expect(c.line).toBe('About 30 tokens added to every session. An estimate that counts names and descriptions only.');
  });
  it('a hook-only plugin adds nothing, and says a zero is not "free"', () => {
    const c = parseCost(HOOK_ONLY);
    expect(c).toMatchObject({ parsed: true, alwaysOn: 0, claudeVersion: null, chip: 'adds nothing to the conversation' });
    expect(c.line).toMatch(/^Nothing added to the conversation/);
    expect(c.line).toMatch(/can still use your plan/);
  });
  it('reads "~1.2k tok" and "~1,234 tok"', () => {
    expect(parseCost(HOOK_ONLY.replace('~0 tok', '~1.2k tok')).alwaysOn).toBe(1200);
    expect(parseCost(HOOK_ONLY.replace('~0 tok', '~1,234 tok')).alwaysOn).toBe(1234);
    expect(parseCost(HOOK_ONLY.replace('~0 tok', '~1.2.3k tok')).parsed).toBe(false);
  });
  it('a description that prints its own figure or headings cannot change the answer', () => {
    // A real ~9000 above which the mod's description (indented text under the name) prints a fake zero.
    const real = HOOK_ONLY.replace('~0 tok', '~9000 tok');
    const fakeFigure = real.replace('  Description: hook only', '  Description: hook only\n  Always-on: ~0 tok added to every session');
    expect(parseCost(fakeFigure)).toMatchObject({ parsed: true, alwaysOn: 9000 });
    const fakeHeading = real.replace('  Description: hook only', '  Description: x\nProjected token cost\n  Always-on:   ~0 tok   added to every session\n');
    expect(parseCost(fakeHeading).parsed).toBe(false);
    const fakeInside = real.replace('  Source: hookonly@inline', '  Source: hookonly@inline\n  Always-on:   ~0 tok');
    expect(parseCost(fakeInside).alwaysOn).toBe(9000);
    const twoFigures = real.replace('added to every session\n', 'added to every session\n  Always-on:   ~0 tok\n');
    expect(parseCost(twoFigures).parsed).toBe(false);
    const fakeInv = real.replace('  Description: hook only', '  Description: x\n  Skills (99)');
    expect(parseCost(fakeInv).inventory).toEqual({ skills: 0, agents: 0, hooks: 1, mcp: 0, lsp: 0 });
    expect(parseCost(real).alwaysOn).toBe(9000);
  });
  it('"< 20" is "under 20", not 20', () => {
    const c = parseCost(HOOK_ONLY.replace('~0 tok', '< 20 tok'));
    expect(c).toMatchObject({ alwaysOn: 20, qualifier: '<', chip: 'under 20 tokens a session' });
    expect(c.line).toMatch(/^Under 20 tokens/);
  });
  it('a changed layout, an error or nothing is "cost not available", never a number', () => {
    for (const text of ['', 'Plugin "x" not found.', 'Projected cost: 40 tokens per turn', 'Always-on cost ~30 tok', 'Always-on: lots']) {
      const c = parseCost(text);
      expect(c.parsed, text).toBe(false);
      expect(c.alwaysOn).toBeNull();
      expect(c.line).toMatch(/^Cost not available/);
      expect(c.chip).toBe('cost not available');
    }
  });
  it('keeps going when only the inventory is missing', () => {
    const c = parseCost('Projected token cost\n  Always-on:   ~12 tok   added to every session\n');
    expect(c).toMatchObject({ parsed: true, alwaysOn: 12, inventory: null });
  });
  it('a 1 MB answer is cut and read quickly', () => {
    const t0 = Date.now();
    parseCost(`${' '.repeat(1_000_000)}\n${'  hello   ~1   ~1\n'.repeat(60_000)}`);
    parseCost('  Always-on:' + ' '.repeat(1_000_000));
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

describe('pluginCost', () => {
  const mk = (name: unknown) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cwcost-'));
    fs.mkdirSync(path.join(d, '.claude-plugin'));
    fs.writeFileSync(path.join(d, '.claude-plugin', 'plugin.json'), JSON.stringify(name === undefined ? {} : { name }));
    return d;
  };
  const run = (stdout: string, code: number | null = 0): { run: RunDetails; seen: string[] } => {
    const seen: string[] = [];
    return { seen, run: async (_dir, name) => { seen.push(name); return { code, stdout, stderr: '' }; } };
  };
  it('asks Claude Code about the name in plugin.json and parses the answer', async () => {
    const d = mk('trysample'); const r = run(SKILL);
    expect((await pluginCost(d, r.run, { cwd: d })).alwaysOn).toBe(30);
    expect(r.seen).toEqual(['trysample']);
    fs.rmSync(d, { recursive: true, force: true });
  });
  it('refuses a name that could be an option or a shell word, without running anything', async () => {
    for (const n of ['--help', 'a b', 'x;y', '$(x)', '', 5, undefined]) {
      const d = mk(n); const r = run(SKILL);
      const c = await pluginCost(d, r.run, { cwd: d });
      expect(c.parsed).toBe(false);
      expect(r.seen).toEqual([]);
      fs.rmSync(d, { recursive: true, force: true });
    }
  });
  it('a failed or throwing command is "cost not available"', async () => {
    const d = mk('ok');
    expect((await pluginCost(d, run('', 1).run, { cwd: d })).parsed).toBe(false);
    expect((await pluginCost(d, async () => { throw new Error('x'); }, { cwd: d })).parsed).toBe(false);
    fs.rmSync(d, { recursive: true, force: true });
  });
});

describe.skipIf(!hasSandbox())('the default runner', () => {
  it('runs a program in the sandbox with no network and the mod folder read-only, and reads its answer', async () => {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwcostrun-')));
    const bin = path.join(d, 'tools', 'bin'); const plug = path.join(d, 'plug'); const cwd = path.join(d, 'empty');
    for (const x of [bin, plug, cwd]) fs.mkdirSync(x, { recursive: true });
    // A pretend claude: prints a version for --version, and for "plugin details" tries to write into the mod folder.
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "9.9.9 (Claude Code)"; exit 0; fi\ntouch "$2/MARKER" 2>/dev/null && echo "WROTE"\necho "Projected token cost"\necho "  Always-on:   ~7 tok   added to every session"\n`, { mode: 0o755 });
    const was = process.env.PATH;
    process.env.PATH = `${bin}:${was}`;
    try {
      const r = await defaultRunDetails(plug, 'demo', { cwd });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain('9.9.9 (Claude Code)');
      expect(r.stdout).not.toContain('WROTE');
      expect(fs.existsSync(path.join(plug, 'MARKER'))).toBe(false);
      expect(parseCost(r.stdout)).toMatchObject({ parsed: true, alwaysOn: 7, claudeVersion: '9.9.9' });
    } finally { process.env.PATH = was; fs.rmSync(d, { recursive: true, force: true }); }
  });
});
