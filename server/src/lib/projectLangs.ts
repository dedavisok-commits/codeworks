import fs from 'node:fs';
import path from 'node:path';
import { FolderProbe } from './folderSafety.js';

/**
 * Which programming languages a project uses, from marker files and file extensions. A bounded, read-only walk: it
 * never follows a link, never opens a file, skips folders that hold other people's code (node_modules, vendor, .git, build
 * output, every dot folder such as .ssh), skips any folder the folder-safety checks skip or lock, stays on the project's own disk
 * (a mounted drive inside it is not entered), reads each folder one entry at a time and stops at LIMITS, so a huge folder
 * cannot hold the server up. Names only: no file content is read.
 */
export const LIMITS = { entries: 4000, depth: 4 } as const;
const SKIP = new Set(['node_modules', '.git', 'vendor', 'dist', 'build', 'target', '.venv', 'venv', '__pycache__', '.next', '.cache', 'coverage', '.codeworks', '.claude', '.tox', '.mypy_cache', 'storage', 'uploads', '.gradle']);

export interface LangDef { id: string; label: string; extensions: string[]; markers: string[] }
export const LANGS: LangDef[] = [
  { id: 'typescript', label: 'TypeScript and JavaScript', extensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'], markers: ['package.json', 'tsconfig.json'] },
  { id: 'python', label: 'Python', extensions: ['.py'], markers: ['pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile'] },
  { id: 'php', label: 'PHP', extensions: ['.php'], markers: ['composer.json'] },
  { id: 'go', label: 'Go', extensions: ['.go'], markers: ['go.mod'] },
  { id: 'rust', label: 'Rust', extensions: ['.rs'], markers: ['Cargo.toml'] },
  { id: 'cpp', label: 'C and C++', extensions: ['.c', '.h', '.cc', '.cpp', '.hpp', '.cxx'], markers: ['CMakeLists.txt', 'Makefile'] },
];

export interface Detected { id: string; label: string; files: number; markers: string[] }

/** The languages found, most files first. A marker alone counts a language in only for the plain ones (not package.json or a Makefile). */
export async function detectLangs(root: string, probe: FolderProbe = new FolderProbe()): Promise<{ found: Detected[]; truncated: boolean }> {
  const files = new Map<string, number>();
  const markers = new Map<string, string[]>();
  let seen = 0; let truncated = false;
  const byExt = new Map<string, string>();
  for (const l of LANGS) for (const e of l.extensions) byExt.set(e, l.id);
  const byMarker = new Map<string, string>();
  for (const l of LANGS) for (const m of l.markers) byMarker.set(m, l.id);
  let dev: number | null = null;
  try { dev = fs.lstatSync(root).dev; } catch { return { found: [], truncated: false }; }
  const walk = async (dir: string, depth: number): Promise<void> => {
    let handle: fs.Dir;
    try { handle = await fs.promises.opendir(dir); } catch { return; }
    try {
      for (;;) {
        if (seen >= LIMITS.entries) { truncated = true; return; }
        const d = await handle.read();
        if (!d) return;
        seen++;
        if (d.isSymbolicLink()) continue;
        const child = path.join(dir, d.name);
        if (d.isDirectory()) {
          if (depth >= LIMITS.depth || d.name.startsWith('.') || SKIP.has(d.name)) continue;
          if (probe.skippedWhy(child) || probe.lockedWhy(child)) continue;
          let st: fs.Stats;
          try { st = fs.lstatSync(child); } catch { continue; }
          if (!st.isDirectory() || st.dev !== dev) continue; // another disk mounted inside the project is not entered
          await walk(child, depth + 1);
          continue;
        }
        if (!d.isFile()) continue;
        const m = byMarker.get(d.name);
        if (m && depth === 0) { const a = markers.get(m) ?? []; a.push(d.name); markers.set(m, a); }
        const e = byExt.get(path.extname(d.name).toLowerCase());
        if (e) files.set(e, (files.get(e) ?? 0) + 1);
      }
    } finally { await handle.close().catch(() => undefined); }
  };
  await walk(root, 0);
  const found: Detected[] = [];
  for (const l of LANGS) {
    const n = files.get(l.id) ?? 0;
    const ms = markers.get(l.id) ?? [];
    // Makefile and package.json alone say little (a Makefile in a PHP site, a package.json for a bundler): a file of the language is needed too.
    if (n > 0 || (ms.length > 0 && !['cpp', 'typescript'].includes(l.id))) found.push({ id: l.id, label: l.label, files: n, markers: ms });
  }
  found.sort((a, b) => b.files - a.files || a.label.localeCompare(b.label));
  return { found, truncated };
}
