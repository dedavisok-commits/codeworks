import { readFileInside } from '../../lib/safeFs.js';
import { cleanRef, type Ecosystem } from '../package-check/names.js';
import { clean, floorOf } from './semver.js';

/**
 * What a project says it depends on: its package.json and composer.json, and the versions its lock files pin. Read with
 * readFileInside (no links, size caps). Nothing is run and nothing is installed: the newest versions come from the public
 * registries by name (features/package-check/lookup.ts).
 */
export interface Want { ecosystem: Ecosystem; name: string; current: string; from: 'lock' | 'range'; dev: boolean; /** Why the public registry must not be asked about it (a private source); the name is then never sent. */ unchecked?: string }
export interface Scan { wants: Want[]; skipped: number; files: string[]; problems: string[] }

const MAX_MANIFEST = 1024 * 1024;
const MAX_LOCK = 8 * 1024 * 1024;
export const MAX_ROWS = 60;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
function read(root: string, rel: string, max: number): { text: string | null } {
  const b = readFileInside(root, rel, max);
  return { text: b ? b.toString('utf8') : null };
}
function parse(root: string, rel: string, max: number, problems: string[]): Record<string, unknown> | null {
  const { text } = read(root, rel, max);
  if (text === null) return null;
  try { return obj(JSON.parse(text)); } catch { problems.push(`${rel} is not valid JSON, so it was not read.`); return null; }
}

/** A range that names a registry package: not a git address, web address, file, workspace, link or alias. */
const registryRange = (r: unknown): r is string => typeof r === 'string' && r.length < 200 && !/^(git|github|http|https|file|link|workspace|npm|portal|patch):|[/#]|^[.~]\//i.test(r.replace(/^[\^~]/, '')) && !r.includes('://');

export function scanProject(root: string): Scan {
  const out: Scan = { wants: [], skipped: 0, files: [], problems: [] };
  const pkg = parse(root, 'package.json', MAX_MANIFEST, out.problems);
  if (pkg) {
    out.files.push('package.json');
    const lock = parse(root, 'package-lock.json', MAX_LOCK, out.problems);
    // The lock entry for a name, as package.json writes it (then lower-case): its version, and whether it came from the public registry.
    const lockEntry = (...names: string[]): { version: string | null; private: boolean } | null => {
      for (const n of names) {
        const e = obj(obj(lock?.packages)[`node_modules/${n}`]);
        const e1 = obj(obj(lock?.dependencies)[n]);
        const entry = Object.keys(e).length ? e : Object.keys(e1).length ? e1 : null;
        if (!entry) continue;
        const resolved = entry.resolved;
        const pub = entry.link !== true && typeof resolved === 'string' && resolved.startsWith('https://registry.npmjs.org/');
        return { version: typeof entry.version === 'string' ? clean(entry.version) : null, private: !pub };
      }
      return null;
    };
    for (const [section, dev] of [['dependencies', false], ['optionalDependencies', false], ['devDependencies', true]] as const) {
      for (const [name, range] of Object.entries(obj(pkg[section]))) {
        const ref = cleanRef({ ecosystem: 'npm', name });
        if (!ref || !registryRange(range)) { out.skipped++; continue; }
        const le = lockEntry(name, ref.name);
        const l = le?.version ?? null;
        const f = l ?? floorOf(range);
        if (!f || !clean(f)) { out.skipped++; continue; }
        out.wants.push({ ecosystem: 'npm', name: ref.name, current: clean(f)!, from: l ? 'lock' : 'range', dev, ...(le?.private ? { unchecked: 'its lock entry is a link or does not come from registry.npmjs.org, so the public registry would not answer for it' } : {}) });
      }
    }
  }
  const comp = parse(root, 'composer.json', MAX_MANIFEST, out.problems);
  if (comp) {
    out.files.push('composer.json');
    const lock = parse(root, 'composer.lock', MAX_LOCK, out.problems);
    const pins = new Map<string, { version: string; packagist: boolean }>();
    for (const k of ['packages', 'packages-dev'] as const) {
      for (const p of Array.isArray(lock?.[k]) ? lock![k] as unknown[] : []) {
        const o = obj(p);
        if (typeof o.name === 'string' && typeof o.version === 'string') {
          const c = clean(o.version);
          let host = '';
          try { host = typeof o.notificationUrl === 'string' ? new URL(o.notificationUrl).hostname : typeof o['notification-url'] === 'string' ? new URL(o['notification-url']).hostname : ''; } catch { /* not an address */ }
          if (c) pins.set(o.name.toLowerCase(), { version: c, packagist: host === 'packagist.org' || host.endsWith('.packagist.org') });
        }
      }
    }
    // With no lock entry, a project that names package sources of its own may get this package from one of them.
    const ownSources = Array.isArray(comp.repositories) ? comp.repositories.length > 0 : Object.keys(obj(comp.repositories)).length > 0;
    for (const [section, dev] of [['require', false], ['require-dev', true]] as const) {
      for (const [name, range] of Object.entries(obj(comp[section]))) {
        if (name === 'php' || /^(ext|lib)-/.test(name) || name.startsWith('php-')) continue;
        const ref = cleanRef({ ecosystem: 'packagist', name });
        if (!ref || typeof range !== 'string' || range.includes('dev-') || range.includes('://')) { out.skipped++; continue; }
        const pin = pins.get(ref.name);
        const l = pin?.version ?? null;
        const f = l ?? floorOf(range);
        if (!f || !clean(f)) { out.skipped++; continue; }
        const priv = pin ? !pin.packagist : ownSources;
        out.wants.push({ ecosystem: 'packagist', name: ref.name, current: clean(f)!, from: l ? 'lock' : 'range', dev, ...(priv ? { unchecked: pin ? "its composer.lock entry does not come from packagist.org, so the public registry would not answer for it" : 'the project names its own package sources, so the public registry would not answer for it' } : {}) });
      }
    }
  }
  return out;
}
