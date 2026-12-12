import { IS_CLEAN } from '../profile';
import { featuresFrom } from './discover';
import type { WebFeature } from './types';

/**
 * Every web feature of this build, found by Vite at build time: each folder of
 * features/ and homeFeatures/ with an index.ts or index.tsx. A new feature edits no shared list. Nothing may run when a
 * feature's index module loads: it only declares.
 *
 * The homeFeatures glob sits behind the edition constant, so the clean build drops it whole (its keys would name the home
 * features' folders). profile/homeOnlyModules.ts also points any other import of one at an empty stand-in there.
 */
const both = import.meta.glob('./*/index.{ts,tsx}', { eager: true });
const home: Record<string, unknown> = IS_CLEAN ? {} : import.meta.glob('../homeFeatures/*/index.{ts,tsx}', { eager: true });

const r = featuresFrom({ ...both, ...home }, IS_CLEAN);
for (const p of r.problems) console.error(`CodeWorks feature not loaded: ${p}`);

/** The web features, one list A to Z by id: switch state is not applied here (lane 1A's store, lane 1B's slots do that). */
export const WEB_FEATURES: readonly WebFeature[] = r.features;
/** Why a feature folder wasn't loaded (empty when all is well; features/discover.test.ts checks it). */
export const WEB_FEATURE_PROBLEMS: readonly string[] = r.problems;
