/**
 * Security scan: the words CodeWorks types for the owner, and the patterns that decide what may stand in them.
 *
 * A job lined up in Up next is typed into a session as the owner's own words, and a scan's findings are written by a program
 * that read the project's code, so a finding's text may carry instructions from that code. The jobs here are therefore fixed
 * sentences with only two things put in: an effort word from a short list, and a finding number and a report folder name that
 * both matched a strict pattern (and the folder was found, as a plain folder, in the project). A finding's own words are never
 * copied into a job.
 */

/** The plugin's one command. Not verified for a plugin loaded from a frozen copy with --plugin-dir (the skills docs write plugin skills as /plugin-name:skill-name); the pending note says so. */
export const SCAN_COMMAND = '/claude-security';
/** A frozen mod's key for a plugin of this name (services/mods/store.ts modKey: the name, 12 characters of the commit, 8 of the source). */
export const PLUGIN_KEY_RE = /^claude-security-[0-9a-f]{12}-[0-9a-f]{8}$/;
/** The plugin's effort levels; low is the default (it skips the map of the code and the threat model on a whole-repository scan). */
export const EFFORTS = ['low', 'medium', 'high'] as const;
export type Effort = (typeof EFFORTS)[number];
/** What a scan covers: the branch's changes (the default) or the whole repository. */
export const SCOPES = ['changes', 'repo'] as const;
export type Scope = (typeof SCOPES)[number];
/**
 * The modes a scan session may start in: manual by default (every command asks). Auto is an explicit pick only, because it runs
 * commands without asking over code that is hostile by assumption. Never Bypass, never "don't ask", never accept-edits.
 */
export const SCAN_MODES = ['manual', 'auto'] as const;
export const DEFAULT_MODE = 'manual';
/**
 * Where the plugin must come from: Anthropic's official plugins repository, at this folder. Assumption (the real place is not
 * confirmed yet; it is one constant to change): a mod named claude-security from any other source never counts.
 */
export const PLUGIN_REPO = 'anthropics/claude-plugins-official';
export const PLUGIN_PATH = 'plugins/claude-security';
/** The report folder the plugin makes in the project, and a finding's number in it. */
export const FOLDER_RE = /^CLAUDE-SECURITY-[0-9A-Za-z._-]{1,60}$/;
export const FINDING_RE = /^F[0-9]{1,4}$/;

/** What starting a scan types: fixed words, an effort from the list. */
export function scanRequest(scope: Scope, effort: Effort): string {
  const what = scope === 'repo' ? 'scan the whole repository' : 'scan my branch';
  return [
    `${SCAN_COMMAND} ${what} at ${effort}`,
    '',
    'CodeWorks › Security scan. This is the scan the owner asked for from the Security scan button. When the plugin asks which option to use, put the question to the owner and wait for the answer.',
    'Do not change any code now. When the scan has finished, say the name of the report folder it made.',
  ].join('\n');
}

/** What picking a finding types: one finding's number and its report folder, both already checked against their patterns. */
export function patchRequest(id: string, folder: string): string {
  if (!FINDING_RE.test(id) || !FOLDER_RE.test(folder)) throw new Error('not a finding number and report folder');
  return [
    `${SCAN_COMMAND} suggest a patch for finding ${id} in ${folder}`,
    '',
    'CodeWorks › Security scan. Draft the patch as a file for the owner to read and apply themselves. Do not change any code now.',
  ].join('\n');
}

/** A job text this feature made, found again by its first words (a request already waiting is not lined up twice). */
export const isScanText = (t: string): boolean => t.startsWith(`${SCAN_COMMAND} `) && t.includes('CodeWorks › Security scan.');
