const KEY = 'cw-prompt-history';
export const HISTORY_MAX = 200;

export function loadHistory(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-HISTORY_MAX) : [];
  } catch { return []; }
}

/** Append (newest last), dropping an identical previous entry and capping at HISTORY_MAX. */
export function pushHistory(h: string[], text: string): string[] {
  const t = text.trim();
  if (!t) return h;
  const next = [...h.filter((x) => x !== text), text].slice(-HISTORY_MAX);
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* quota or blocked */ }
  return next;
}
