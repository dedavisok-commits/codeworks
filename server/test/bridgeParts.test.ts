import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { LISTS, MOD, cleanHome, cleanHomeIndex, packBridge, partProblems, readParts } from '../../scripts/bridge-parts.ts';

/**
 * The bridge mod's parts lists: every part is listed once, its hooks registered in
 * order (lowest first, ties by id), and the clean edition's home list comes out empty.
 */

const ROOT = path.resolve(import.meta.dirname, '..', '..');

describe('the bridge parts lists in this repo', () => {
  it('have no problems', () => {
    expect(partProblems(ROOT)).toEqual([]);
  });

  it("today's handlers keep their place: Ask Claude 100, Artifacts 200, the core 300, in that order", () => {
    expect(readParts(ROOT, LISTS[0]).slice(0, 3).map(p => [p.id, p.order, p.feature])).toEqual([
      ['artifacts', 200, undefined], ['ask-claude', 100, undefined], ['core', 300, undefined],
    ]);
    const index = fs.readFileSync(path.join(ROOT, MOD, 'hooks/parts/index.ts'), 'utf8');
    expect(index).toMatch(/ {2}askClaude\(on\)\n {2}artifacts\(on\)\n {2}core\(on\)\n/);
  });

  it('git merges both lists line by line (merge=union), so two branches adding parts keep both', () => {
    const attrs = fs.readFileSync(path.join(ROOT, '.gitattributes'), 'utf8');
    for (const l of LISTS) expect(attrs).toMatch(new RegExp(`^${MOD}/${l.index} merge=union$`, 'm'));
  });
});

describe('the parts check', () => {
  let root: string;
  const mod = (f: string) => path.join(root, MOD, f);
  const write = (f: string, text: string) => { fs.mkdirSync(path.dirname(mod(f)), { recursive: true }); fs.writeFileSync(mod(f), text); };
  const part = (id: string, order: number, feature?: string, body = '') => [
    "import type { On } from 'claude-code'",
    "import { isOn, type BridgePart } from './kit.ts'",
    `export const part: BridgePart = { id: '${id}', ${feature ? `feature: '${feature}', ` : ''}order: ${order} }`,
    `export function register(on: On): void {${body}}`,
    '',
  ].join('\n');
  const list = (fn: string, imports: string[], calls: string[]) => [
    "import type { On } from 'claude-code'",
    '',
    ...imports.map(n => `import { register as ${n} } from './${n}.ts'`),
    '',
    '/** in order */',
    `export function ${fn}(on: On): void {`,
    ...calls.map(n => `  ${n}(on)`),
    '}',
    '',
  ].join('\n');

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cwbridgeparts-'));
    write('hooks/register.tsx', 'export const register = on => {\n  registerParts(on)\n  registerHomeParts(on)\n}\n');
    write('hooks/parts/kit.ts', '');
    write('hooks/parts/alpha.ts', part('alpha', 100));
    write('hooks/parts/beta.ts', part('beta', 400, 'beta-feature', "\n  on('classic.Stop', async ($, e, next) => { const r = await next(e); if (!(await isOn($, part.feature))) return r; return r })\n"));
    write('hooks/parts/index.ts', list('registerParts', ['alpha', 'beta'], ['alpha', 'beta']));
    write('hooks/homeParts/index.ts', list('registerHomeParts', [], []));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('passes a good tree', () => {
    expect(partProblems(root)).toEqual([]);
  });

  it('refuses calls out of order, a missing call, an unlisted part and imports out of A-to-Z order', () => {
    write('hooks/parts/index.ts', list('registerParts', ['alpha', 'beta'], ['beta', 'alpha']));
    expect(partProblems(root).join('\n')).toMatch(/must call alpha\(on\), beta\(on\), one per line, in that order/);
    write('hooks/parts/index.ts', list('registerParts', ['alpha', 'beta'], ['alpha']));
    expect(partProblems(root).join('\n')).toMatch(/must call alpha\(on\), beta\(on\)/);
    write('hooks/parts/index.ts', list('registerParts', ['beta', 'alpha'], ['alpha', 'beta']));
    expect(partProblems(root).join('\n')).toMatch(/aren't A to Z/);
    write('hooks/parts/index.ts', list('registerParts', ['alpha'], ['alpha']));
    expect(partProblems(root).join('\n')).toMatch(/beta\.ts is in no list/);
  });

  it('orders ties by id, and a home part may share an order with a shared one', () => {
    write('hooks/parts/gamma.ts', part('gamma', 100));
    write('hooks/parts/index.ts', list('registerParts', ['alpha', 'beta', 'gamma'], ['alpha', 'gamma', 'beta']));
    expect(partProblems(root)).toEqual([]);
    write('hooks/homeParts/delta.ts', part('delta', 100).replace("'./kit.ts'", "'../parts/kit.ts'"));
    write('hooks/homeParts/index.ts', list('registerHomeParts', ['delta'], ['delta']));
    expect(partProblems(root)).toEqual([]);
  });

  it("refuses a feature's part with a hook that doesn't ask isOn first, and two parts with one id", () => {
    write('hooks/parts/beta.ts', part('beta', 400, 'beta-feature', "\n  on('classic.Stop', async ($, e, next) => next(e))\n"));
    expect(partProblems(root).join('\n')).toMatch(/not every hook of it asks isOn\(\$, part\.feature\) first \(0 of 1\)/);
    write('hooks/parts/beta.ts', part('alpha', 400));
    expect(partProblems(root).join('\n')).toMatch(/imported as beta; name it alpha|two parts have the id "alpha"/);
  });

  it('refuses a part with no one-line declaration, and a register.tsx that skips a list', () => {
    write('hooks/parts/alpha.ts', "export const part = {\n  id: 'alpha', order: 100 }\nexport function register(on: On): void {}\n");
    expect(partProblems(root).join('\n')).toMatch(/alpha\.ts has no one-line "export const part: BridgePart/);
    write('hooks/register.tsx', 'export const register = on => {\n  registerParts(on)\n}\n');
    expect(partProblems(root).join('\n')).toMatch(/register\.tsx must call registerParts\(on\), then registerHomeParts\(on\)/);
  });

  it("refuses a feature's part that hands `on` to another function (its hooks couldn't be counted)", () => {
    write('hooks/parts/beta.ts', part('beta', 400, 'beta-feature', "\n  registerMore(on)\n  on('classic.Stop', { stop_hook_active: [true, false] }, async ($, e, next) => { const r = await next(e); if (!(await isOn($, part.feature))) return r; return r })\n"));
    expect(partProblems(root).join('\n')).toMatch(/hands `on` to another function \("registerMore\(on\)"\)/);
  });

  it('refuses two hooks anywhere in hooks/ on one event with the same matcher (the mod would not load), and ignores comments', () => {
    write('hooks/parts/alpha.ts', part('alpha', 100, undefined, "\n  on('classic.Stop', { hook_event_name: 'Stop' }, async ($, e, next) => next(e))\n"));
    write('hooks/other.ts', "export function registerOther(on) {\n  on('classic.Stop', {\n    hook_event_name: 'Stop',\n  }, async ($, e, next) => next(e))\n}\n");
    expect(partProblems(root).join('\n')).toMatch(/two hooks on classic\.Stop with the same matcher \(\{hook_event_name:'Stop'\}\) in hooks\/other\.ts and hooks\/parts\/alpha\.ts/);
    write('hooks/other.ts', "export function registerOther(on) {\n  on('classic.Stop', { hook_event_name: 'Stop', stop_hook_active: [true, false] }, async ($, e, next) => next(e))\n  // on('classic.Stop', { hook_event_name: 'Stop' }, async ($, e, next) => next(e))\n}\n");
    expect(partProblems(root)).toEqual([]);
    write('hooks/other.ts', "export function registerOther(on) {\n  on('session.start', async ($, e, next) => next(e))\n  on('session.start', async ($, e, next) => next(e))\n}\n");
    expect(partProblems(root).join('\n')).toMatch(/two hooks on session\.start with the same matcher \(\(no matcher\)\)/);
  });

  it("the clean edition's home list keeps its header and an empty function, and the home parts' files go", () => {
    write('hooks/homeParts/delta.ts', part('delta', 500));
    write('hooks/homeParts/index.ts', list('registerHomeParts', ['delta'], ['delta']));
    const text = cleanHomeIndex(fs.readFileSync(mod('hooks/homeParts/index.ts'), 'utf8'));
    expect(text).not.toMatch(/delta/);
    expect(text).toContain('export function registerHomeParts(on: On): void {\n}');
    cleanHome(path.join(root, MOD));
    expect(fs.readdirSync(mod('hooks/homeParts'))).toEqual(['index.ts']);
    expect(fs.readFileSync(mod('hooks/homeParts/index.ts'), 'utf8')).toBe(text);
    // The repo's own home list comes out the same way.
    const real = fs.readFileSync(path.join(ROOT, MOD, 'hooks/homeParts/index.ts'), 'utf8');
    expect(cleanHomeIndex(real)).toContain('export function registerHomeParts(on: On): void {');
  });
});

describe("the clean package's copy of the mod (scripts/pack-clean.sh's bridge block, packBridge)", () => {
  let dir: string;
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('copies what git tracks, empties the home parts, drops every comment, makes the fallbacks neutral and the author CodeWorks', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwbridgepack-'));
    const mod = path.join(dir, 'codeworks-bridge');
    // As pack-clean.sh copies it: the files git tracks (the new ones too), less tests and README.
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', '.', ':!:test', ':!:README.md'], { cwd: path.join(ROOT, MOD), encoding: 'utf8' }).split('\n').filter(Boolean);
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(mod, f)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, MOD, f), path.join(mod, f));
    }
    // A home part, so emptying the list is seen to work.
    fs.writeFileSync(path.join(mod, 'hooks/homeParts/zzHome.ts'), "import type { On } from 'claude-code'\nimport type { BridgePart } from '../parts/kit.ts'\nexport const part: BridgePart = { id: 'zz-home', order: 500 }\nexport function register(on: On): void { void on }\n");
    const index = path.join(mod, 'hooks/homeParts/index.ts');
    fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace(/\n\n\/\*\* Registers every home part/, "\n\nimport { register as zzHome } from './zzHome.ts'\n\n/** Registers every home part").replace(/^ {2}void on.*$/m, '$&\n  zzHome(on)'));

    packBridge(mod);

    expect(fs.readdirSync(path.join(mod, 'hooks/homeParts'))).toEqual(['index.ts']);
    expect(fs.readFileSync(index, 'utf8')).not.toMatch(/zzHome/);
    expect(fs.readFileSync(path.join(mod, 'hooks/homeDefaults.ts'), 'utf8')).toBe("export const FALLBACK_OWNER = 'the owner'\nexport const FALLBACK_STOP_DIRS: readonly string[] = []\n");
    expect(JSON.parse(fs.readFileSync(path.join(mod, '.claude-plugin/plugin.json'), 'utf8')).author).toEqual({ name: 'CodeWorks' });
    expect(fs.existsSync(path.join(mod, 'test'))).toBe(false);
    const code = (fs.readdirSync(path.join(mod, 'hooks'), { recursive: true }) as string[]).filter(f => /\.(?:tsx?|mts|mjs)$/.test(f));
    // Every code file in every folder: parts/, homeParts/, kit/ included.
    expect(code).toEqual(expect.arrayContaining(['register.tsx', 'parts/core.tsx', 'parts/kit.ts', 'homeParts/index.ts', 'kit/bashWords.mjs']));
    for (const f of code) {
      const text = fs.readFileSync(path.join(mod, 'hooks', f), 'utf8');
      expect(text, f).not.toMatch(/^\s*(?:\/\/|\/\*)/m);
      // Still code TypeScript reads without a syntax error.
      const out = ts.transpileModule(text, { fileName: f, reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.React, jsxFactory: 'h', allowJs: true } });
      expect(out.diagnostics?.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')) ?? [], f).toEqual([]);
    }
  });
});
