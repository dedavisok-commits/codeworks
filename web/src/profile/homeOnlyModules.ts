/**
 * The modules (paths under web/src, no extension) that only the home edition has: the Control page's box column and every
 * home-only feature (the Client servers window is one). The Android tools, the OpenClaw column and Settings › Other boxes
 * are in both editions, each behind its switch (Settings › Features). The clean build never bundles
 * them: the Vite plugin in help/shotsPlugin.ts points any import of one at an empty stand-in, so none of their code or
 * wording (device names, paths, addresses) is in the clean build. A name ending in `*` takes every module starting with it.
 *
 * Pure data (no imports): the Vite plugin reads it in Node. Keep it to modules that are imported only as a default (a
 * component), since the stand-in has nothing else to give.
 */
export const HOME_ONLY_MODULES: readonly string[] = [
  'win/control/BoxColumn',
  // Home-only features: every module under web/src/homeFeatures/. features/all.ts imports them
  // only through import.meta.glob and skips a stand-in, so the default-only stand-in is enough.
  'homeFeatures/*',
];
