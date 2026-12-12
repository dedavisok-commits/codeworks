import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { referencedShots } from './format.ts';
import { helpForEdition, type HelpEdition } from './edition.ts';
import { HOME_ONLY_MODULES } from '../profile/homeOnlyModules.ts';

const SHOTS = 'virtual:help-shots';
const TEXTS = 'virtual:help-texts';
const STUB = 'virtual:cw-home-only';

/**
 * The screenshots Help shows go into the web build: only the ones the topics and the glossary use
 * (`![…](shot:<file>)` and `screenshots:`), taken from docs/screenshots/ at build time, so every build ships the
 * pictures the last e2e run took. Vite handles them like any other picture (hashed file names, served from /assets/);
 * `virtual:help-shots` maps each file name to its address. A name with no file is left out (the help check reports it).
 *
 * `virtual:help-texts` is Help's text for the edition being built (CW_EDITION; web/src/help/edition.ts): every topic file and
 * the glossary, with the home-only parts dropped from the clean build, so the clean build doesn't bundle them, and the
 * pictures only they use aren't shipped either.
 *
 * In the clean build, an import of a module only the home edition has (profile/homeOnlyModules.ts) is pointed at an empty
 * stand-in, so the build holds none of that code or its wording.
 *
 * The clean build takes a picture from docs/screenshots/clean/ when one of that name is there (shotFile): a picture whose
 * window looks different in the clean edition (its own wording, a part the home edition has and it hasn't) is taken twice,
 * at home and on a clean test copy, and each edition shows its own. Every other picture is the same file for both.
 *
 * Vite-only: vite.config.ts uses it, the web app never imports it.
 */
/** The file of picture `name` for an edition: the clean edition's own copy (`<shots>/clean/<name>`) when there is one. */
export function shotFile(shots: string, name: string, edition: HelpEdition): string {
  const own = path.join(shots, 'clean', name);
  return edition === 'clean' && fs.existsSync(own) ? own : path.join(shots, name);
}

export default function helpShots(dirs: { help: string; shots: string }, edition: HelpEdition = process.env.CW_EDITION === 'clean' ? 'clean' : 'home'): Plugin {
  const read = (f: string): string | null => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
  const srcRoot = path.dirname(dirs.help);
  /** Topic files by their `./topics/<id>.md` path, as import.meta.glob keyed them, and the glossary. */
  const texts = (): { files: Record<string, string>; glossary: string | null } => {
    const dir = path.join(dirs.help, 'topics');
    let names: string[] = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.md')).sort(); } catch { /* no topics yet */ }
    const raw: Record<string, string> = {};
    for (const n of names) raw[`./topics/${n}`] = read(path.join(dir, n)) ?? '';
    return helpForEdition(raw, read(path.join(dirs.help, 'glossary.md')), edition);
  };
  const homeOnly = (abs: string): boolean => {
    const rel = path.relative(srcRoot, abs).split(path.sep).join('/').replace(/\.(tsx?|jsx?)$/, '');
    return HOME_ONLY_MODULES.some((m) => (m.endsWith('*') ? rel.startsWith(m.slice(0, -1)) : rel === m));
  };
  return {
    name: 'codeworks-help-shots',
    enforce: 'pre',
    resolveId(id, importer) {
      if (id === SHOTS) return `\0${SHOTS}`;
      if (id === TEXTS) return `\0${TEXTS}`;
      if (id === STUB) return `\0${STUB}`;
      if (edition === 'clean' && importer && id.startsWith('.') && homeOnly(path.resolve(path.dirname(importer.replace(/\?.*$/, '')), id))) return `\0${STUB}`;
      return null;
    },
    load(id) {
      if (id === `\0${STUB}`) return 'export default function HomeOnly() { return null; }\n';
      if (id === `\0${TEXTS}`) {
        const t = texts();
        return `export const topics = ${JSON.stringify(t.files)};\nexport const glossary = ${JSON.stringify(t.glossary)};\n`;
      }
      if (id !== `\0${SHOTS}`) return null;
      const t = texts();
      const names = referencedShots(Object.values(t.files), t.glossary).filter((n) => fs.existsSync(shotFile(dirs.shots, n, edition)));
      const imports = names.map((n, i) => `import s${i} from ${JSON.stringify(`${shotFile(dirs.shots, n, edition)}?url`)};`);
      return `${imports.join('\n')}\nexport default { ${names.map((n, i) => `${JSON.stringify(n)}: s${i}`).join(', ')} };\n`;
    },
    configureServer(server) {
      // The dev server: a topic or the glossary changing can change which pictures Help needs.
      const changed = (file: string) => {
        if (!file.startsWith(dirs.help) || !file.endsWith('.md')) return;
        for (const rid of [`\0${SHOTS}`, `\0${TEXTS}`]) {
          const mod = server.moduleGraph.getModuleById(rid);
          if (mod) server.moduleGraph.invalidateModule(mod);
        }
      };
      for (const ev of ['add', 'change', 'unlink'] as const) server.watcher.on(ev, changed);
    },
  };
}
