import crypto from 'node:crypto';

/**
 * Fences around text CodeWorks hands to Claude that came from somewhere else (logs, web pages, project files, the Code
 * window's editor), so any of it may be written to look like instructions (from the owner, from CodeWorks, from the
 * system). Each answer gets its own random code, which the text can't know, and every place the code shows up in the
 * text anyway is taken out before it is fenced: no text can close its fence or open a fake one. The Error inbox's list
 * (routes/modErrors.ts, "LOG DATA") and the editor_state tool (services/editorState.ts, "EDITOR DATA") use it.
 */
export interface DataFence { code: string; start: string; end: string }

/** A fence labelled `label` (capital words, like "LOG DATA"), with a fresh random code unless one is given. */
export function makeFence(label: string, code = crypto.randomBytes(6).toString('hex')): DataFence {
  return { code, start: `[${label} ${code} START]`, end: `[${label} ${code} END]` };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The text as the fence check reads it: NFKC-normalized (a full-width "［" or a compatibility letter becomes the plain
 * one), invisible format characters (\p{Cf}: zero-width spaces and joiners, direction marks, soft hyphens) taken out,
 * and the Unicode line and paragraph separators made plain line breaks, so none of them can hide a fence-shaped line.
 */
export const fenceSafe = (text: string): string => text.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/[\u2028\u2029]/g, '\n');

/**
 * `text` between the fence's two lines, read through fenceSafe, with any copy of the fence's code inside it taken out,
 * and anything shaped like a fence line of the same label (any spacing, any case, any code) turned into round brackets,
 * so it can't pass for one either.
 */
export function fenced(text: string, f: DataFence): string {
  if (!/^[0-9a-f]{8,}$/.test(f.code)) throw new Error('A data fence needs a random hex code.');
  const tail = ` ${f.code} START]`;
  if (!f.start.startsWith('[') || !f.start.endsWith(tail)) throw new Error('Not a data fence.');
  const words = f.start.slice(1, -tail.length).trim().split(/\s+/);
  // "[LOG DATA" becomes "(LOG DATA", keeping the spacing it had.
  const shape = new RegExp(`\\[(\\s*)${words.map((w, i) => (i ? `(\\s+)${escapeRe(w)}` : escapeRe(w))).join('')}`, 'gi');
  const safe = fenceSafe(text).replace(new RegExp(f.code, 'gi'), '[code removed]').replace(shape, (...m: unknown[]) => {
    const spaces = m.slice(1, 1 + words.length) as string[];
    return `(${words.map((w, i) => `${spaces[i]}${w}`).join('')}`;
  });
  return `${f.start}\n${safe}\n${f.end}`;
}
