// The bridge mod's parts lists: reading them, checking them, and the clean
// edition's empty home list. Usage, from the repo's top folder:
//   npx tsx scripts/bridge-parts.ts check                 say what is wrong with the lists (exit 1), or nothing
//   npx tsx scripts/bridge-parts.ts clean-home <mod dir>   in a copy of the mod (the clean package, the clean source):
//                                                          empty homeParts/index.ts and delete the home parts' files
//   npx tsx scripts/bridge-parts.ts pack <mod dir>         in the clean package's copy of the mod (scripts/pack-clean.sh):
//                                                          clean-home, then no comments in any code file under hooks/,
//                                                          the home fallbacks made neutral, the author made CodeWorks
// server/test/bridgeParts.test.ts runs the check with the server's tests.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const MOD = 'mods/codeworks-bridge';
export const LISTS = [
  { dir: 'hooks/parts', index: 'hooks/parts/index.ts', fn: 'registerParts', kit: './kit.ts' },
  { dir: 'hooks/homeParts', index: 'hooks/homeParts/index.ts', fn: 'registerHomeParts', kit: '../parts/kit.ts' },
] as const;
/** Files in a parts folder that are not parts. */
const NOT_PARTS = new Set(['index.ts', 'kit.ts']);

/** One import line of a list: `import { register as <name> } from './<file>'`. */
const IMPORT_LINE = /^import \{ register as ([A-Za-z][A-Za-z0-9]*) \} from '\.\/([A-Za-z][A-Za-z0-9]*\.tsx?)'$/;
/** One call line of a list's register function: `  <name>(on)`. */
const CALL_LINE = /^ {2}([A-Za-z][A-Za-z0-9]*)\(on\)$/;
/** A call that hands `on` to another function: `registerX(on)`, `wire(on, ...)` (not `on(...)` itself). */
const HAND_OFF = /\b(?!on\b)[A-Za-z_$][\w$]*[ \t]*\([ \t]*on[ \t]*[,)]/;
/** A hook registration with its event and matcher: `on('<event>', { ... }, async` or `on('<event>', async`. */
const HOOK_RE = /\bon\(\s*'([^']+)'\s*,\s*(\{[^()]*?\}\s*,\s*)?(?:async\b|\(|[A-Za-z_$])/g;
/** A part's declaration, on one line: `export const part: BridgePart = { id: '...', feature: '...', order: N }`. */
const PART_LINE = /^export const part: BridgePart = \{ id: '([a-z][a-z0-9-]*)', (?:feature: '([a-z][a-z0-9-]*)', )?order: (\d+) \}$/m;

export type PartEntry = { name: string; file: string; id: string; feature?: string; order: number };

/** The lines of a list that name a part: its import lines and its call lines. */
const isPartLine = (line: string) => IMPORT_LINE.test(line) || CALL_LINE.test(line);

/** A home list with every part taken out: what the clean edition gets (its header, an empty register function). */
export function cleanHomeIndex(text: string): string {
  return text.split('\n').filter(l => !isPartLine(l)).join('\n');
}

/** Problems with the two lists, in plain words; empty when all is well. */
export function partProblems(root: string): string[] {
  const problems: string[] = [];
  const ids = new Map<string, string>();
  for (const list of LISTS) {
    const dir = path.join(root, MOD, list.dir);
    const index = path.join(root, MOD, list.index);
    if (!fs.existsSync(index)) { problems.push(`${list.index} is missing`); continue; }
    const lines = fs.readFileSync(index, 'utf8').split('\n');
    const imports = lines.flatMap(l => { const m = IMPORT_LINE.exec(l); return m ? [{ name: m[1], file: m[2] }] : []; });
    const calls = lines.flatMap(l => { const m = CALL_LINE.exec(l); return m ? [m[1]] : []; });
    const strays = lines.filter(l => /^import\b/.test(l) && !IMPORT_LINE.test(l) && !/^import type \{ On \} from 'claude-code'$/.test(l));
    for (const l of strays) problems.push(`${list.index}: "${l}" isn't a part's import line (import { register as <name> } from './<file>')`);
    if (!lines.some(l => l.startsWith(`export function ${list.fn}(on: On): void {`))) problems.push(`${list.index} has no "export function ${list.fn}(on: On): void {"`);
    const names = imports.map(i => i.name);
    const az = [...names].sort((a, b) => a.localeCompare(b));
    if (names.join() !== az.join()) problems.push(`${list.index}: the import lines aren't A to Z by name (${az.join(', ')})`);
    const entries: PartEntry[] = [];
    for (const imp of imports) {
      const file = path.join(dir, imp.file);
      if (!fs.existsSync(file)) { problems.push(`${list.index} imports ${imp.file}, which is missing`); continue; }
      const text = fs.readFileSync(file, 'utf8');
      const m = PART_LINE.exec(text);
      if (!m) { problems.push(`${list.dir}/${imp.file} has no one-line "export const part: BridgePart = { id: '...', order: N }" (feature: '...' before order when it has one)`); continue; }
      if (!/^export function register\(on: On\): void\b/m.test(text)) problems.push(`${list.dir}/${imp.file} has no "export function register(on: On): void"`);
      const e: PartEntry = { name: imp.name, file: imp.file, id: m[1], feature: m[2], order: Number(m[3]) };
      const expectedName = e.id.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
      if (imp.name !== expectedName) problems.push(`${list.index}: the part "${e.id}" is imported as ${imp.name}; name it ${expectedName}`);
      if (ids.has(e.id)) problems.push(`two parts have the id "${e.id}" (${ids.get(e.id)} and ${list.dir}/${imp.file})`);
      ids.set(e.id, `${list.dir}/${imp.file}`);
      if (e.feature) {
        const handOff = text.split('\n').find(l => !/^\s*(?:\/\/|\*|\/\*)/.test(l) && HAND_OFF.test(l));
        if (handOff) problems.push(`${list.dir}/${imp.file} belongs to the feature "${e.feature}" but hands \`on\` to another function ("${handOff.trim()}"): a feature's part registers its own hooks, so each can be seen to ask isOn first`);
        const hooks = (text.match(/\bon\(\s*'/g) ?? []).length;
        const asks = (text.match(/\bisOn(?:Now)?\(\$, part\.feature\)/g) ?? []).length;
        if (asks < hooks) problems.push(`${list.dir}/${imp.file} belongs to the feature "${e.feature}" but not every hook of it asks isOn($, part.feature) first (${asks} of ${hooks})`);
        if (!new RegExp(`from '${list.kit.replace(/[.]/g, '\\.')}'`).test(text)) problems.push(`${list.dir}/${imp.file} belongs to a feature but doesn't import isOn from ${list.kit}`);
      }
      entries.push(e);
    }
    const sorted = [...entries].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)).map(e => e.name);
    if (calls.join() !== sorted.join()) problems.push(`${list.index}: ${list.fn} must call ${sorted.length ? sorted.map(n => `${n}(on)`).join(', ') : 'nothing'}, one per line, in that order (lowest order first, ties by id); it calls ${calls.length ? calls.map(n => `${n}(on)`).join(', ') : 'nothing'}`);
    if (fs.existsSync(dir)) {
      for (const f of fs.readdirSync(dir)) {
        if (NOT_PARTS.has(f) || !/\.tsx?$/.test(f)) continue;
        if (!imports.some(i => i.file === f)) problems.push(`${list.dir}/${f} is in no list: add its import and call lines to ${list.index}`);
      }
    }
    if (list.fn === 'registerHomeParts') {
      const clean = cleanHomeIndex(lines.join('\n'));
      if (/\bregister as\b|^ {2}[A-Za-z]+\(on\)$/m.test(clean)) problems.push(`${list.index}: a part line the clean edition can't take out (one import or call per line, written as the list's other lines)`);
    }
  }
  // The engine refuses a second hook of one mod on the same event with the same matcher, and then the whole mod fails to
  // load: no two registrations anywhere in hooks/ may share both.
  const seen = new Map<string, string>();
  const hooksDir = path.join(root, MOD, 'hooks');
  const files = fs.existsSync(hooksDir) ? (fs.readdirSync(hooksDir, { recursive: true }) as string[]).filter(f => /\.tsx?$/.test(f) && !f.startsWith('kit/')).sort() : [];
  for (const f of files) {
    const text = fs.readFileSync(path.join(hooksDir, f), 'utf8').split('\n').filter(l => !/^\s*(?:\/\/|\*|\/\*)/.test(l)).join('\n');
    for (const m of text.matchAll(HOOK_RE)) {
      const key = `${m[1]} ${(m[2] ?? '').replace(/,\s*$/, '').replace(/\s+/g, '').replace(/,([}\]])/g, '$1') || '(no matcher)'}`;
      const where = `hooks/${f}`;
      if (seen.has(key)) problems.push(`two hooks on ${m[1]} with the same matcher (${key.slice(m[1].length + 1)}) in ${seen.get(key)} and ${where}: the mod wouldn't load; give one its own matcher`);
      else seen.set(key, where);
    }
  }
  const register = path.join(root, MOD, 'hooks/register.tsx');
  const reg = fs.existsSync(register) ? fs.readFileSync(register, 'utf8') : '';
  if (!/registerParts\(on\)\n\s*registerHomeParts\(on\)/.test(reg)) problems.push('hooks/register.tsx must call registerParts(on), then registerHomeParts(on)');
  return problems;
}

/** The parts of a list, as the check reads them (for tests). */
export function readParts(root: string, list: (typeof LISTS)[number]): PartEntry[] {
  const lines = fs.readFileSync(path.join(root, MOD, list.index), 'utf8').split('\n');
  return lines.flatMap(l => {
    const m = IMPORT_LINE.exec(l);
    if (!m) return [];
    const p = PART_LINE.exec(fs.readFileSync(path.join(root, MOD, list.dir, m[2]), 'utf8'));
    return p ? [{ name: m[1], file: m[2], id: p[1], feature: p[2], order: Number(p[3]) }] : [];
  });
}

/** In a copy of the mod: the home list emptied, the home parts' files gone. */
export function cleanHome(modDir: string): void {
  const dir = path.join(modDir, 'hooks', 'homeParts');
  const index = path.join(dir, 'index.ts');
  if (!fs.existsSync(index)) return;
  const text = cleanHomeIndex(fs.readFileSync(index, 'utf8'));
  for (const f of fs.readdirSync(dir)) if (f !== 'index.ts') fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  fs.writeFileSync(index, text);
}

/** The code files whose comments the package drops, by extension, and how TypeScript reads each. */
const PACK_KINDS: Record<string, ts.ScriptKind> = { '.ts': ts.ScriptKind.TS, '.tsx': ts.ScriptKind.TSX, '.mts': ts.ScriptKind.TS, '.mjs': ts.ScriptKind.JS };

/**
 * The clean package's copy of the mod (a copy of what git tracks, without tests and README): the home parts emptied
 * out (cleanHome); every code file under hooks/, subfolders included, printed again without comments (TypeScript's
 * printer keeps TypeScript); the home edition's fallbacks (used when owner.json can't be read) made neutral, since a
 * clean install always writes owner.json; and the manifest's author made CodeWorks.
 */
export function packBridge(modDir: string): void {
  cleanHome(modDir);
  const hooks = path.join(modDir, 'hooks');
  const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
  for (const rel of fs.readdirSync(hooks, { recursive: true }) as string[]) {
    const file = path.join(hooks, rel);
    const kind = PACK_KINDS[path.extname(file)];
    if (kind === undefined || !fs.statSync(file).isFile()) continue;
    const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, kind);
    fs.writeFileSync(file, printer.printFile(sf));
  }
  fs.writeFileSync(path.join(hooks, 'homeDefaults.ts'), "export const FALLBACK_OWNER = 'the owner'\nexport const FALLBACK_STOP_DIRS: readonly string[] = []\n");
  const pj = path.join(modDir, '.claude-plugin', 'plugin.json');
  if (fs.existsSync(pj)) {
    const j = JSON.parse(fs.readFileSync(pj, 'utf8'));
    j.author = { name: 'CodeWorks' };
    fs.writeFileSync(pj, JSON.stringify(j, null, 2) + '\n');
  }
}

function main(argv: string[]): number {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (argv[0] === 'check') {
    const problems = partProblems(root);
    for (const p of problems) console.error(`bridge-parts: ${p}`);
    return problems.length ? 1 : 0;
  }
  if (argv[0] === 'clean-home' && argv[1]) { cleanHome(path.resolve(argv[1])); return 0; }
  if (argv[0] === 'pack' && argv[1]) { packBridge(path.resolve(argv[1])); return 0; }
  console.error('usage: npx tsx scripts/bridge-parts.ts check | clean-home <mod dir> | pack <mod dir>');
  return 2;
}

let isMain = false;
try { isMain = !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { /* imported */ }
if (isMain) process.exit(main(process.argv.slice(2)));
