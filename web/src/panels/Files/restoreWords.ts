/**
 * Words and times the Restore points tab shows, in a module of their own so a feature's part of the tab (slot
 * restore.section, e.g. Reset to starter) can use them without importing the tab itself.
 */

/** What CodeWorks never records, so a restore never changes or deletes (server: ALWAYS_OUT, NO_GITIGNORE_OUT, MAX_FILE). */
export const NEVER_RECORDED = 'Never changed or deleted, because CodeWorks never records them: files the project\'s .gitignore leaves out; '
  + '.codeworks and node_modules folders anywhere; the cache folders .cache, .next, .nuxt, .gradle, .turbo, .parcel-cache, .pytest_cache, '
  + '.venv and coverage at the top of the project; dist, build and vendor at the top when the project has no .gitignore; '
  + 'files over 5 MB; and git repositories inside the project.';

export function when(at: number, now = Date.now()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = new Date(now).toDateString() === d.toDateString() ? 'Today' : d.toLocaleDateString([], { weekday: 'short' });
  const s = Math.max(0, Math.round((now - at) / 1000));
  const ago = s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : `${Math.floor(s / 3600)} hr ago`;
  return `${day} ${time} · ${ago}`;
}
