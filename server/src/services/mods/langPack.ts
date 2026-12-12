import fs from 'node:fs';
import path from 'node:path';
import { MODS_DIR } from '../../config.js';
import { detectLangs } from '../../lib/projectLangs.js';

/**
 * Language help for a project. A language server is a program that understands one language's code the way an editor
 * does; with one running, Claude Code sees type errors right after an edit. This only reads and reports: it detects the project's
 * languages (lib/projectLangs.ts), looks on the PATH for each language's program without running it, and, for the languages
 * whose program is an npm package, reads a pinned install's lock file to say whether what is there is the pinned version and
 * hash. It never installs anything and never runs a program: the exact install command is shown for the person to run, and a
 * mod that starts a program is still checked and turned on like any other.
 *
 * Left out, and why (each is also in the Help topic): PHP (intelephense is proprietary; Phpactor comes from composer and has no
 * hash we can pin), Go and Rust (their servers come from the language's own installer, no pinned hash), and any installing by
 * CodeWorks itself (it needs network, which the sandboxed command runner never gives), putting the tools folder on a session's
 * PATH (so Claude Code does not yet use a copy installed there), and measuring a running server's memory.
 */
export const LANG_TOOLS_DIR = `${MODS_DIR}-lang-tools`;

export interface PinnedPackage { name: string; version: string; integrity: string }
export interface LangPack {
  id: string;
  /** The program Claude Code starts. */
  program: string;
  /** Pinned npm packages that bring it (exact versions with their sha512 integrity), or null when CodeWorks has no pinned way. */
  pins: PinnedPackage[] | null;
  /** Where a program with no pinned way comes from, plain words. */
  otherWay: string;
  /** The oldest Node.js the package needs, from its package.json engines. */
  minNode?: string;
  /** What to look for among the mods in Find more or Recommended. */
  plugin: string | null;
}

export const PACKS: LangPack[] = [
  {
    id: 'typescript', program: 'typescript-language-server', plugin: 'typescript-lsp', otherWay: '', minNode: '22.22.2',
    pins: [
      { name: 'typescript-language-server', version: '6.0.3', integrity: 'sha512-iAxKyLXRNbnxGfCGZ/j4ilAb0PSNommvTvcghF8B8sq5JFGDKEQwzNEFZ0KTYEwzcA7rtRa+2OPeouiFR8L5KA==' },
      { name: 'typescript', version: '5.9.3', integrity: 'sha512-jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==' },
    ],
  },
  {
    id: 'python', program: 'basedpyright-langserver', plugin: 'pyright-lsp', otherWay: '', minNode: '14.0.0',
    pins: [{ name: 'basedpyright', version: '1.40.2', integrity: 'sha512-9uld8+5tZC2Gxf8nIynyunK0N4xn01W1ApzLMXDAcuA8uJq2QSfldYn9gSbxn9MWR8wmHDo7GaEHLhlnLFHaJA==' }],
  },
  { id: 'cpp', program: 'clangd', plugin: 'clangd-lsp', pins: null, otherWay: 'clangd comes with the server\'s system packages (the install tool for the Code window adds it).' },
  { id: 'php', program: 'intelephense', plugin: 'php-lsp', pins: null, otherWay: 'Left out: Intelephense is proprietary, and the free alternative (Phpactor) comes from composer with no hash CodeWorks can pin.' },
  { id: 'go', program: 'gopls', plugin: 'gopls-lsp', pins: null, otherWay: 'Left out: gopls comes from Go\'s own installer, with no hash CodeWorks can pin.' },
  { id: 'rust', program: 'rust-analyzer', plugin: 'rust-analyzer-lsp', pins: null, otherWay: 'Left out: rust-analyzer comes from rustup, with no hash CodeWorks can pin.' },
];

/** The command to show for a pinned pack: exact versions, no install scripts, into a folder of its own (never system-wide). */
export function installCommand(p: LangPack, dir = LANG_TOOLS_DIR): string | null {
  if (!p.pins) return null;
  return `npm install --ignore-scripts --no-audit --no-fund --save-exact --prefix '${dir.replace(/'/g, "'\\''")}' ${p.pins.map((x) => `${x.name}@${x.version}`).join(' ')}`;
}

/** Is `program` an executable file in one of the PATH folders? Looks only; never runs it. */
export function onPath(program: string, pathVar = process.env.PATH ?? ''): string | null {
  if (!/^[A-Za-z0-9._-]{1,60}$/.test(program)) return null;
  for (const d of pathVar.split(':')) {
    if (!d.startsWith('/')) continue;
    const f = path.join(d, program);
    try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) return f; } catch { /* not here */ }
  }
  return null;
}

/** Is `have` (like 22.22.1) at least `need` (like 22.22.2)? Dotted numbers only; anything else counts as not enough. */
export function nodeAtLeast(have: string, need: string): boolean {
  const a = have.split('.').slice(0, 3).map(Number); const b = need.split('.').slice(0, 3).map(Number);
  if (a.length < 3 || b.length < 3 || [...a, ...b].some((n) => !Number.isInteger(n))) return false;
  for (let i = 0; i < 3; i++) { if (a[i]! !== b[i]!) return a[i]! > b[i]!; }
  return true;
}

export type PinnedState = 'absent' | 'matches' | 'differs';
/** Reads the lock file npm left in the tools folder: do the pinned packages show the pinned version and hash? */
export function pinnedState(p: LangPack, dir = LANG_TOOLS_DIR): PinnedState {
  if (!p.pins) return 'absent';
  let lock: { packages?: Record<string, { version?: unknown; integrity?: unknown }> };
  try {
    const f = path.join(dir, 'package-lock.json');
    const st = fs.lstatSync(f);
    if (!st.isFile() || st.size > 5_000_000) return 'absent';
    lock = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch { return 'absent'; }
  const pk = lock.packages ?? {};
  let any = false;
  for (const x of p.pins) {
    const e = pk[`node_modules/${x.name}`];
    if (!e) return 'absent';
    any = true;
    if (e.version !== x.version || e.integrity !== x.integrity) return 'differs';
  }
  return any ? 'matches' : 'absent';
}

export interface LanguageHelp {
  id: string;
  label: string;
  files: number;
  program: string;
  /** Where a file with the program's name was found on CodeWorks' own PATH, or null (it is not checked or run). */
  foundAt: string | null;
  pinned: PinnedState | 'none';
  command: string | null;
  /** The mod that tells Claude Code to use it, by name. */
  plugin: string | null;
  otherWay: string;
  /** Why the pinned install can't be used on this server, or null. */
  blocked: string | null;
  /** Memory a running server uses: not measured (no language server was run in this build). */
  memory: 'not measured';
}
export interface LanguageState { project: string; truncated: boolean; languages: LanguageHelp[]; toolsDir: string }

const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; state: LanguageState }>();
/** The answer about a project, kept for about a minute (a walk of a big project is not repeated on every look); `fresh` skips it. */
export async function languageHelp(realProject: string, o: { fresh?: boolean; now?: number } = {}): Promise<LanguageState> {
  const now = o.now ?? Date.now();
  const hit = cache.get(realProject);
  if (!o.fresh && hit && now - hit.at < CACHE_MS) return hit.state;
  const state = await computeHelp(realProject);
  if (cache.size >= 50) cache.clear();
  cache.set(realProject, { at: now, state });
  return state;
}
export function forgetLanguageHelp() { cache.clear(); }

async function computeHelp(realProject: string): Promise<LanguageState> {
  const { found, truncated } = await detectLangs(realProject);
  const label = new Map(found.map((f) => [f.id, f]));
  const languages: LanguageHelp[] = [];
  for (const f of found) {
    const p = PACKS.find((x) => x.id === f.id);
    if (!p) continue;
    languages.push({
      id: f.id, label: label.get(f.id)!.label, files: f.files, program: p.program, foundAt: onPath(p.program),
      pinned: p.pins ? pinnedState(p) : 'none', command: installCommand(p), plugin: p.plugin, otherWay: p.otherWay, memory: 'not measured',
      blocked: p.minNode && !nodeAtLeast(process.versions.node, p.minNode) ? `Its pinned version needs Node.js ${p.minNode} or newer; this server runs ${process.versions.node}.` : null,
    });
  }
  return { project: realProject, truncated, languages, toolsDir: LANG_TOOLS_DIR };
}
