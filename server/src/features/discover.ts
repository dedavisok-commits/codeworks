import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { EDU_DEFAULT, FEATURE_GROUPS, FEATURE_ID, type FeatureDefinition, type ServerFeature } from './types.js';
import { RESERVED_IDS } from './rules.js';
import { loaderTimeouts, within } from './timeout.js';

/**
 * Finds the server's features: every folder of features/ (both
 * editions) and, for the home edition, of homeFeatures/, beside this file's folder. Each folder's index (index.ts when
 * run from source by tsx or vitest, index.js in a tsc build) is imported and must export `feature`.
 *
 * Read at start with readdir, so a new feature edits no shared list. A tsc build leaves a deleted feature's old output
 * in dist/: the server's build empties dist/features and dist/homeFeatures first (lane 1A), and the clean package is
 * built in an empty folder and has no homeFeatures at all (scripts/pack-clean.sh).
 *
 * Discovery only: no switches, routes or services (the loader, lane 1A, does those). A folder that can't be used is
 * reported in `problems`, never thrown, so one broken feature can't stop CodeWorks starting. Two folders with the same id
 * (one in features/, one in homeFeatures/) are both left out, as the web side does (features/discover.ts).
 */

export type FeatureDir = 'features' | 'homeFeatures';
export interface FoundFeature { dir: FeatureDir; folder: string; feature: ServerFeature }
export interface Discovery { found: FoundFeature[]; problems: string[] }

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** The folder holding features/ and homeFeatures/: server/src from source, server/dist (or the package's) when built. */
export const FEATURES_ROOT = path.dirname(HERE);
/** The extension the running code has: .ts from source, .js when built. */
export const OWN_EXT: 'ts' | 'js' = import.meta.url.endsWith('.ts') ? 'ts' : 'js';

/** Why a definition breaks the contract's rules (empty: none). `dir` is the folder it was found in. */
export function definitionProblems(d: Partial<FeatureDefinition>, folder: string, dir: FeatureDir): string[] {
  const out: string[] = [];
  const at = `${dir}/${folder}`;
  if (d.id !== folder) out.push(`${at}: its id is ${JSON.stringify(d.id)}, but it must be its folder's name`);
  if (typeof d.title !== 'string' || !d.title.trim()) out.push(`${at}: it has no title`);
  if (typeof d.description !== 'string' || !d.description.trim()) out.push(`${at}: it has no description`);
  if (!(FEATURE_GROUPS as readonly unknown[]).includes(d.group)) out.push(`${at}: its group ${JSON.stringify(d.group)} is not one of ${FEATURE_GROUPS.join(', ')}`);
  const wantEdition = dir === 'homeFeatures' ? 'home' : 'both';
  if (d.edition !== wantEdition) out.push(`${at}: its edition must be '${wantEdition}' in ${dir}/`);
  if (d.edition === 'home' && d.group !== 'none') out.push(`${at}: a home-only feature has no switch, so its group must be 'none'`);
  if (d.needs !== undefined && (typeof d.needs !== 'string' || !FEATURE_ID.test(d.needs) || d.needs === d.id)) out.push(`${at}: its needs must be another feature's id`);
  const def = d.defaultOn;
  if (d.group === 'none') {
    if (def !== undefined) out.push(`${at}: group 'none' is always on, so it must not have defaultOn`);
  } else if (!def || typeof def.home !== 'boolean' || typeof def.clean !== 'boolean') {
    out.push(`${at}: it needs defaultOn: { home, clean }`);
  } else if (d.group === 'safety' && (def.home !== false || def.clean !== true)) {
    out.push(`${at}: a Safety feature starts off at home and on in clean: defaultOn { home: false, clean: true }`);
  } else if (d.group === 'edu' && (def.home !== EDU_DEFAULT.home || def.clean !== EDU_DEFAULT.clean)) {
    out.push(`${at}: an Education feature follows the group's one switch: defaultOn { home: ${EDU_DEFAULT.home}, clean: ${EDU_DEFAULT.clean} }`);
  }
  return out;
}

/** The feature folders under root/dir, A to Z (only folders; files such as types.ts are skipped). */
function foldersOf(root: string, dir: FeatureDir): string[] {
  try {
    return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch { return []; } // no such folder yet
}

/**
 * Every feature this edition has, one list A to Z by id. home: also read homeFeatures/ (false for the clean edition).
 * root and ext are for tests and for checking a build (default: this file's own tree).
 */
export async function discoverFeatures(opts: { home: boolean; root?: string; ext?: 'ts' | 'js' }): Promise<Discovery> {
  const root = opts.root ?? FEATURES_ROOT;
  const ext = opts.ext ?? OWN_EXT;
  const found: FoundFeature[] = [];
  const problems: string[] = [];
  const dirs = (opts.home ? ['features', 'homeFeatures'] : ['features']) as FeatureDir[];
  const listed = dirs.map((dir) => ({ dir, folders: foldersOf(root, dir) }));
  // One id, one feature: when both folders have it, neither is loaded (the web side does the same).
  const twice = new Set(listed.length > 1 ? listed[0].folders.filter((f) => listed[1].folders.includes(f)) : []);
  for (const id of twice) problems.push(`features/${id} and homeFeatures/${id}: two features have the id ${id}, so neither is loaded`);
  for (const { dir, folders } of listed) {
    for (const folder of folders) {
      const at = `${dir}/${folder}`;
      if (twice.has(folder)) continue;
      if (!FEATURE_ID.test(folder)) { problems.push(`${at}: a feature folder's name is lower-case letters, digits and hyphens (2 to 40, starting with a letter)`); continue; }
      if (RESERVED_IDS.has(folder)) { problems.push(`${at}: ${folder} is a name CodeWorks keeps for itself (features/rules.ts RESERVED_IDS)`); continue; }
      const file = path.join(root, dir, folder, `index.${ext}`);
      if (!fs.existsSync(file)) { problems.push(`${at}: it has no index.${ext}`); continue; }
      let mod: { feature?: unknown };
      try { mod = (await within(import(pathToFileURL(file).href), loaderTimeouts.step, 'its module')) as { feature?: unknown }; } catch (e) { problems.push(`${at}: it failed to load: ${(e as Error).message}`); continue; }
      const f = mod.feature;
      if (!f || typeof f !== 'object') { problems.push(`${at}: its index doesn't export \`feature\``); continue; }
      const why = definitionProblems(f as Partial<FeatureDefinition>, folder, dir);
      if (why.length) { problems.push(...why); continue; }
      found.push({ dir, folder, feature: f as ServerFeature });
    }
  }
  return { found: found.sort((a, b) => a.folder.localeCompare(b.folder)), problems };
}
