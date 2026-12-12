import { hasUnsafeText } from './unsafeText';

/**
 * Start links: `<address>#start?project=<name>&mode=<mode>&q=<message>`. The part after # never goes to the server or its
 * logs. A link only fills in the New session dialog; the person presses Start. Everything in it is data from outside: the message is
 * refused whole when it holds a hidden or direction-changing character or is over 5,000 characters, the mode is one of three (never
 * Auto or Bypass, and a link with no good mode opens on Ask me first, not on the default), and the project is a name looked up in
 * this server's project list, never a path.
 */
export const START_MESSAGE_MAX = 5000;
export const START_LONG = 1000;
/** The longest address part read at all, counted encoded (a plain ASCII message of 5,000 characters fits; accented or non-Latin text grows six to nine times, so far fewer of those do). Over it, nothing of the link is used. */
export const START_HASH_MAX = 16000;
export const START_MODES = ['manual', 'plan', 'acceptEdits'] as const;
export type StartMode = (typeof START_MODES)[number];
const PREFIX = '#start?';

/** Collapses runs of more than two blank lines to two, and trims blank lines at both ends (a run of line breaks could push the end of a message out of sight). */
export function tidyMessage(text: string): string {
  const out: string[] = [];
  let blanks = 0;
  for (const line of text.split('\n')) {
    if (line.trim() === '') { blanks++; if (blanks > 2) continue; } else blanks = 0;
    out.push(line);
  }
  return out.join('\n').replace(/^\s*\n/, '').trimEnd();
}
/** Runs of blank-looking characters (no-break and wide spaces, and the like), or long stacks of combining marks, can hide text: refused. */
export function hasHidingRun(text: string): boolean {
  let blank = 0; let marks = 0;
  for (const ch of text) {
    if (/\p{Zs}/u.test(ch) && ch !== ' ') { if (++blank > 3) return true; } else blank = 0;
    if (/\p{M}/u.test(ch)) { if (++marks > 4) return true; } else marks = 0;
  }
  return false;
}

export interface StartLink { project: string; mode: StartMode; prompt: string; notes: string[] }

/** The link in an address hash, or null when the hash is not a start link. Never throws. */
export function parseStartLink(hash: string): StartLink | null {
  if (typeof hash !== 'string' || !hash.startsWith(PREFIX)) return null;
  const notes: string[] = [];
  if (hash.length > START_HASH_MAX) return { project: '', mode: 'manual', prompt: '', notes: ['The link is too long to read, so none of it was used.'] };
  let params: URLSearchParams;
  try { params = new URLSearchParams(hash.slice(PREFIX.length)); } catch { return { project: '', mode: 'manual', prompt: '', notes: ["The link couldn't be read."] }; }
  let project = params.get('project') ?? '';
  if (project.length > 100 || hasUnsafeText(project, '')) { notes.push('The project name in the link was not used.'); project = ''; }
  const asked = params.get('mode');
  const askedShown = asked !== null && /^[A-Za-z]{1,20}$/.test(asked) ? `The mode "${asked}"` : 'The mode in the link'; // never quote text from outside unfiltered
  const mode = (START_MODES as readonly string[]).includes(asked ?? '') ? (asked as StartMode) : 'manual';
  if (asked && !(START_MODES as readonly string[]).includes(asked)) notes.push(`${askedShown} is not one a link may set, so it opens on Ask me first.`);
  let prompt = params.get('q') ?? '';
  if (prompt.length > START_MESSAGE_MAX) { notes.push(`The message in the link is longer than ${START_MESSAGE_MAX.toLocaleString('en-US')} characters, so it was not used.`); prompt = ''; }
  else if (hasUnsafeText(prompt) || hasHidingRun(prompt)) { notes.push('The message in the link held hidden or direction-changing characters, so it was not used.'); prompt = ''; }
  else { const tidy = tidyMessage(prompt); if (tidy !== prompt.trimEnd()) notes.push('Extra blank lines at the ends or in the middle of the link\'s message were removed.'); prompt = tidy; }
  return { project, mode, prompt, notes };
}

/** Builds a link from what the dialog holds; null (with the reason) when the message could not be read back the same. */
export function buildStartLink(base: string, o: { project: string; mode: string; prompt: string }): { url: string } | { problem: string } {
  if (o.prompt.length > START_MESSAGE_MAX) return { problem: `The message is longer than ${START_MESSAGE_MAX.toLocaleString('en-US')} characters.` };
  if (hasUnsafeText(o.prompt)) return { problem: 'The message holds hidden or direction-changing characters.' };
  const p = new URLSearchParams();
  if (o.project) p.set('project', o.project);
  if ((START_MODES as readonly string[]).includes(o.mode)) p.set('mode', o.mode);
  if (o.prompt) p.set('q', o.prompt);
  const url = `${base}${PREFIX}${p.toString()}`;
  // The link must read back exactly as it is: not too long once encoded, and nothing the reader would remove or refuse.
  const back = parseStartLink(url.slice(url.indexOf(PREFIX)));
  if (!back || back.notes.length || back.prompt !== o.prompt.trimEnd() || back.project !== o.project) return { problem: 'This message cannot be read back from a link as it is (it is too long once encoded, or has extra blank lines or hidden characters), so no link was made. Shorten it.' };
  return { url };
}

/** The values the dialog opens with, once the project name is looked up (the unique project of that name, else none). */
export function resolveStart(link: StartLink, projects: ReadonlyArray<{ name: string; path: string }>): { folder?: string; notes: string[] } {
  if (!link.project) return { notes: [] };
  const hits = projects.filter((p) => p.name === link.project);
  if (hits.length === 1) return { folder: hits[0].path, notes: [] };
  return { notes: [hits.length ? `Two projects are called "${link.project}", so no folder was picked from the link.` : `No project called "${link.project}" was found here, so no folder was picked from the link.`] };
}
