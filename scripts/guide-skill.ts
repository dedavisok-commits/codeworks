// Makes the CodeWorks Guide skill: CodeWorks' own Help, as a Claude Code plugin for the clean edition. Usage, from
// the repo's top folder:
//   npx tsx scripts/guide-skill.ts --out <folder>     write the plugin into a new or empty folder (pack-clean.sh uses it)
//   npx tsx scripts/guide-skill.ts --check            make it in memory and in a throwaway folder, and fail if a clean topic is
//                                                     missing, a picture or Help link is left, the description is too long, or the
//                                                     server's own check of the plugin (features/guide-skill) refuses it
// --root <folder> reads another copy of the repo (the tests use it). Writing refuses while the Help check fails (a guide built
// over out-of-date Help would repeat it); --no-help-check skips that (the tests, and check.sh, which runs the Help check itself).
// Exit 0: done. Exit 1: refused or failed. Exit 2: it could not run (bad arguments, a folder that is not empty).
// The made files are the clean edition's Help (web/src/help/edition.ts helpForEdition) in the shape web/src/help/guideSkill.ts
// describes; no model is called.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkHelp, formatReport } from '../web/src/help/helpCheck.ts';
import { buildGuide, type Guide } from '../web/src/help/guideSkill.ts';
import { GUIDE_PLUGIN } from '../web/src/help/guideSkill.ts';
import { readPack } from '../server/src/features/skills-pack/check.ts';

const TOPICS = 'web/src/help/topics';
const GLOSSARY = 'web/src/help/glossary.md';

/** The Help source of a repo: topic path → text, and the glossary. */
export function readHelp(root: string): { topics: Record<string, string>; glossary: string | null } {
  const topics: Record<string, string> = {};
  for (const n of fs.readdirSync(path.join(root, TOPICS)).sort()) {
    if (n.endsWith('.md')) topics[`${TOPICS}/${n}`] = fs.readFileSync(path.join(root, TOPICS, n), 'utf8');
  }
  let glossary: string | null = null;
  try { glossary = fs.readFileSync(path.join(root, GLOSSARY), 'utf8'); } catch { /* none */ }
  return { topics, glossary };
}

export function guideOf(root: string): Guide {
  const h = readHelp(root);
  return buildGuide(h.topics, h.glossary);
}

/** Writes the files into `dir` (new or empty; never overwrites a file). */
export function writeGuide(g: Guide, dir: string): void {
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error('The folder is not empty.');
  for (const [rel, text] of Object.entries(g.files)) {
    const dest = path.join(dir, rel);
    if (!path.resolve(dest).startsWith(path.resolve(dir) + path.sep)) throw new Error('A path leads outside the folder.');
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o755 });
    fs.writeFileSync(dest, text, { mode: 0o644, flag: 'wx' });
    // importing the server's check loads config.ts, which sets umask 077: the files are made readable by whoever unpacks them
    fs.chmodSync(dest, 0o644);
  }
  const folders = new Set<string>();
  for (const rel of Object.keys(g.files)) for (let d = path.dirname(rel); d !== '.'; d = path.dirname(d)) folders.add(d);
  fs.chmodSync(dir, 0o755);
  for (const d of folders) fs.chmodSync(path.join(dir, d), 0o755);
}

/** Every plain file under `dir` as path → text (a link or other thing is reported as a problem by the caller's compare). */
function readFolder(dir: string): Record<string, string> | null {
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  const visit = (abs: string, rel: string): boolean => {
    for (const name of fs.readdirSync(abs).sort()) {
      const r = rel ? `${rel}/${name}` : name;
      const st = fs.lstatSync(path.join(abs, name));
      if (st.isDirectory()) { if (!visit(path.join(abs, name), r)) return false; } else if (st.isFile() && st.size <= 1024 * 1024) out[r] = fs.readFileSync(path.join(abs, name), 'utf8'); else return false;
    }
    return true;
  };
  return visit(dir, '') ? out : null;
}

/** Why a guide folder already in the tree (a committed copy, the clean source's) is not what Help makes now, or []. */
export function driftProblems(have: Record<string, string> | null, g: Guide): string[] {
  if (have === null) return ['mods/codeworks-guide holds something that is not a plain file'];
  const names = new Set([...Object.keys(have), ...Object.keys(g.files)]);
  const differ = [...names].filter((n) => have[n] !== g.files[n]).sort();
  return differ.length ? [`mods/codeworks-guide is not what Help makes now (${differ.length} file(s) differ, first: ${differ[0]}); remake it with --out`] : [];
}

/** The server's check of a made plugin, as it runs at every launch (features/guide-skill/check.ts reads it the same way). */
export function serverProblems(g: Guide): string[] {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cwguide-'));
  try {
    const dir = path.join(tmp, 'pack');
    writeGuide(g, dir);
    // off-limits names: the profile's own list when it loads, none in the clean source
    return readPack(dir, undefined, { name: GUIDE_PLUGIN, reference: true }).problems;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

export function main(argv: string[]): number {
  // a flag's value is the next word, and never another flag
  let badValue = false;
  const take = (flag: string): string | null => {
    const i = argv.indexOf(flag);
    if (i < 0) return null;
    const v = argv[i + 1];
    if (!v || v.startsWith('--')) { badValue = true; return null; }
    return v;
  };
  const rootArg = take('--root');
  const root = path.resolve(rootArg ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const out = take('--out');
  const check = argv.includes('--check');
  const known = new Set(['--out', '--check', '--root', '--no-help-check']);
  const stray = argv.filter((a, i) => a.startsWith('--') ? !known.has(a) : !['--out', '--root'].includes(argv[i - 1] ?? ''));
  if (badValue || stray.length || (!out && !check) || (out && check)) {
    console.error('Usage: npx tsx scripts/guide-skill.ts --out <folder> [--no-help-check]   |   npx tsx scripts/guide-skill.ts --check   [--root <folder>]');
    return 2;
  }
  if (out && !argv.includes('--no-help-check')) {
    const report = checkHelp(root);
    if (!report.ok) { console.error(formatReport(report)); console.error('guide-skill: Help is failing its check, so the guide would repeat it. Fix Help first.'); return 1; }
  }
  const g = guideOf(root);
  const problems = [...g.problems, ...(Object.hasOwn(g.files, 'skills/ask/reference/glossary.md') ? [] : ['Help has no glossary']), ...serverProblems(g)];
  // a copy already in the tree (the clean source carries one) must be what Help makes now, so it cannot drift
  const there = path.join(root, 'mods', 'codeworks-guide');
  if (check && fs.existsSync(there)) { let have: Record<string, string> | null = null; try { have = readFolder(there); } catch { /* reported below */ } problems.push(...driftProblems(have, g)); }
  if (problems.length) { for (const p of problems) console.error(`guide-skill: ${p}`); return 1; }
  if (check) { console.log(`guide skill: ${g.topics.length} topics, ${Object.keys(g.files).length} files: OK`); return 0; }
  try { writeGuide(g, path.resolve(out!)); } catch (e) { console.error(`guide-skill: ${(e as Error).message}`); return 2; }
  console.log(`guide skill: ${g.topics.length} topics, ${Object.keys(g.files).length} files written to ${out}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
