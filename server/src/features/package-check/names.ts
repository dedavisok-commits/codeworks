import { createHash } from 'node:crypto';

/**
 * The New-package check's package names: which package system, the name as the registry spells it, a version
 * when the command pinned an exact one, and whether it comes from outside the registry (a git address, a web address).
 * Every name is cut to its system's longest before any pattern runs on it, and every pattern is anchored with no nested
 * repeats, so a long or odd name costs nothing.
 */

export type Ecosystem = 'npm' | 'pypi' | 'packagist';
export const ECOSYSTEMS: readonly Ecosystem[] = ['npm', 'pypi', 'packagist'];
export const ECOSYSTEM_WORDS: Record<Ecosystem, string> = { npm: 'npm', pypi: 'PyPI', packagist: 'Packagist' };

export interface PackageRef {
  ecosystem: Ecosystem;
  /** The registry's spelling (PyPI's normalised: lower case, runs of - _ . as one -; npm's old unscoped mixed-case names as written). */
  name: string;
  /** An exact version the command named (1.2.3), else none: the newest is looked at. */
  version?: string;
  /** From outside the registry (git, a web address): it can't be checked there. */
  outside?: boolean;
  /** The command named its own package index (--registry, --index-url ...): the public registry can't answer for it. */
  custom?: boolean;
}

/** The most packages one check looks at; a command naming more is asked about as a whole. */
export const MAX_PACKAGES = 30;
const MAX_NAME = 214;

const NPM_NAME = /^(@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/i;
const PYPI_NAME = /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/i;
const COMPOSER_NAME = /^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*$/;
const EXACT = /^v?\d{1,6}(\.\d{1,6}){1,3}([-+.][0-9a-z.]{1,40})?$/i;

/** A PyPI name as the registry keys it (PEP 503). */
export const normalPypi = (n: string): string => n.toLowerCase().replace(/[-_.]+/g, '-');

/** One package as the bridge sent it, checked and put in the registry's spelling; null when it isn't a package name at all. */
export function cleanRef(x: unknown): PackageRef | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  const eco = o.ecosystem;
  if (eco !== 'npm' && eco !== 'pypi' && eco !== 'packagist') return null;
  if (typeof o.name !== 'string') return null;
  // From outside the registry: never dropped. The whole text is kept apart from what is shown: a long one is cut for showing,
  // with a fingerprint of all of it, so two different addresses never read as the same one.
  if (o.outside === true) {
    const full = o.name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
    if (!full) return { ecosystem: eco, name: '(no address given)', outside: true };
    if (full.length <= 200) return { ecosystem: eco, name: full, outside: true };
    return { ecosystem: eco, name: `${full.slice(0, 180)}… [${createHash('sha256').update(full).digest('hex').slice(0, 12)}]`, outside: true };
  }
  const raw = o.name.trim().slice(0, MAX_NAME + 1);
  if (!raw || raw.length > MAX_NAME) return null;
  const version = typeof o.version === 'string' && o.version.length <= 60 && EXACT.test(o.version) ? o.version.replace(/^v/i, '') : undefined;
  const extra = { ...(version ? { version } : {}), ...(o.custom === true ? { custom: true } : {}) };
  // npm keys a package by its exact spelling, and a few old unscoped names (CSSselect, JSONStream) have capitals: those keep
  // theirs, or the lookup would read another package or none. Scoped names are always lower case on npm.
  if (eco === 'npm') return NPM_NAME.test(raw) ? { ecosystem: eco, name: raw.startsWith('@') ? raw.toLowerCase() : raw, ...extra } : null;
  if (eco === 'pypi') return PYPI_NAME.test(raw) ? { ecosystem: eco, name: normalPypi(raw), ...extra } : null;
  return COMPOSER_NAME.test(raw.toLowerCase()) ? { ecosystem: eco, name: raw.toLowerCase(), ...extra } : null;
}

/** The package as a person reads it: "left-pad (npm)", "requests 2.31.0 (PyPI)". */
export const refText = (r: PackageRef): string => `${r.name}${r.version ? ` ${r.version}` : ''} (${ECOSYSTEM_WORDS[r.ecosystem]})`;

/** The key a package is cached and accepted under: its registry spelling (npm's JSONStream and jsonstream are two packages). */
export const refKey = (r: PackageRef): string => `${r.ecosystem}:${r.name}`;
