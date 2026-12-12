import { useEffect, useState } from 'react';
import { api } from '../../lib/api';

/**
 * The Learning dial, web side: one project's level as the server sends it (server/src/features/learning-dial/routes.ts)
 * and the words the New session row, Status & helpers and Help share. Every part reads the reply defensively: a bad or partial
 * reply shows nothing rather than breaking a window.
 */
export const LEVEL_IDS = ['just-do-it', 'explain', 'pair', 'coach', 'off'] as const;
export type LevelId = (typeof LEVEL_IDS)[number];

export const LABELS: Record<LevelId, string> = { 'just-do-it': 'Just do it', explain: 'Explain', pair: 'Pair', coach: 'Coach', off: 'Off' };
export const WORDS: Record<LevelId, string> = {
  'just-do-it': 'Claude does the work, as CodeWorks always has.',
  explain: 'Claude does the work and explains its reasons as it goes.',
  pair: 'Claude leaves gaps marked TODO(human) for you to fill in, and each one becomes a "Your turn" task.',
  coach: 'Claude asks you questions and does not edit the files you name; you write them.',
  off: 'Claude may read, look things up and plan, but it edits nothing.',
};
/** Said wherever the level is chosen: what it is and is not. */
export const HONEST = 'A learning aid and a clear rule between you and Claude, not a lock: you own this computer and can change it, and a shell command can still write a file.';
export const RESTART = 'Coach and Off refuse edits in a running session within about 30 seconds; the style and the note reach a session when it is started or restarted.';

export interface LevelView {
  level: LevelId; label: string; words: string; files: string[]; source: 'assignment' | 'project' | 'default'; from: string | null;
}

export const isLevelId = (x: unknown): x is LevelId => typeof x === 'string' && (LEVEL_IDS as readonly string[]).includes(x);

export function cleanView(r: unknown): LevelView | null {
  const o = (r && typeof r === 'object' ? r : null) as Record<string, unknown> | null;
  if (!o || !isLevelId(o.level)) return null;
  const source = o.source === 'assignment' || o.source === 'project' ? o.source : 'default';
  return {
    level: o.level, label: LABELS[o.level], words: WORDS[o.level],
    files: Array.isArray(o.files) ? o.files.filter((f): f is string => typeof f === 'string').slice(0, 20) : [],
    source, from: typeof o.from === 'string' && o.from ? o.from : null,
  };
}

/** The one line Status & helpers shows. */
export function levelLine(v: LevelView): string {
  const where = v.source === 'assignment' ? ` (set by the assignment${v.from ? `: ${v.from}` : ''})` : v.source === 'default' ? ' (not set: the default)' : '';
  return `Learning level: ${v.label}${where}. ${v.words}`;
}

/** A project's level, read when shown and again whenever `again` changes. */
export function useLevel(url: string | null, again = 0): LevelView | null {
  const [view, setView] = useState<LevelView | null>(null);
  useEffect(() => {
    if (!url) { setView(null); return; }
    let live = true;
    api<unknown>(url).then((r) => { if (live) setView(cleanView(r)); }).catch(() => { if (live) setView(null); });
    return () => { live = false; };
  }, [url, again]);
  return view;
}
