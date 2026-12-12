import { IS_CLEAN } from '../profile';

/**
 * The window kinds only the home edition has: the Class policy and Client
 * servers windows, the Teacher board and Watch links. The clean edition leaves them out of every menu that lists the kinds of window (workbook.ts
 * VIEW_KINDS_AZ), and a saved layout that names one shows a plain note instead (views.tsx NotInEdition), kept as it is; a
 * kind no list here names (one a newer CodeWorks added) gets "Needs a newer CodeWorks" instead. The Android windows (Phone,
 * Logcat, Android builds, Mobile flows) are in both editions, shown while Android tools is switched on (viewKinds.ts feature).
 *
 * The kinds' lines (labels, colours) are in viewKinds.ts HOME_VIEWS, which the clean build drops. These plain names
 * stay in both builds so the clean edition can tell the two notes apart: they are ordinary words, not private (Help's
 * contents order, help/manifest.ts, lists them too). A new home-only window kind is added to both (viewKinds.test.ts
 * checks they agree).
 */
export const HOME_ONLY_VIEWS: ReadonlySet<string> = new Set(['clients', 'teacherboard', 'watchlinks', 'classpolicy']);

/** This window kind exists in the edition this build is. */
export function viewInEdition(kind: string): boolean {
  return !IS_CLEAN || !HOME_ONLY_VIEWS.has(kind);
}
