import type { WebFeature } from './types';

/**
 * Turns what Vite's import.meta.glob found (all.ts) into the web features, one list A to Z by id
 * Keys are the glob's paths (`./<id>/index.tsx`, `../homeFeatures/<id>/index.ts`);
 * a feature's id must be its folder's name. Two folders with the same id are both left out, as the server does
 * (server/src/features/discover.ts). With `standIns`, a homeFeatures module the clean build replaced with its empty
 * stand-in (help/shotsPlugin.ts: a default export only) is skipped quietly. Anything else that can't be used is reported
 * in `problems`, never thrown, so one broken feature can't stop the interface.
 */
export function featuresFrom(found: Record<string, unknown>, standIns = false): { features: WebFeature[]; problems: string[] } {
  const problems: string[] = [];
  const folderOf = (key: string) => /\/([^/]+)\/index\.tsx?$/.exec(key)?.[1] ?? key;
  const keys = Object.keys(found);
  const byFolder = new Map<string, string[]>();
  for (const k of keys) byFolder.set(folderOf(k), [...(byFolder.get(folderOf(k)) ?? []), k]);
  const features: WebFeature[] = [];
  for (const [folder, ks] of [...byFolder].sort(([a], [b]) => a.localeCompare(b))) {
    if (ks.length > 1) { problems.push(`${ks.sort().join(' and ')}: two features have the id ${folder}, so neither is loaded`); continue; }
    const key = ks[0];
    const mod = found[key] as { feature?: unknown } | null | undefined;
    const f = mod?.feature as WebFeature | undefined;
    if (!f || typeof f !== 'object') {
      if (!(standIns && key.includes('homeFeatures/'))) problems.push(`${key}: it doesn't export \`feature\``);
      continue;
    }
    if (f.id !== folder) { problems.push(`${key}: its id is ${JSON.stringify(f.id)}, but it must be its folder's name`); continue; }
    features.push(f);
  }
  return { features, problems };
}
