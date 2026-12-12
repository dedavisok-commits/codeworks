import type { CwEvent, SessionView } from '../../lib/types';

export interface NeedItem {
  /** Stable key; dismissing stores it. A new question or failure gets a new key. */
  key: string;
  kind: 'needs_input' | 'failed';
  session: SessionView;
  title: string;
  message: string;
  detail?: string;
  at: number;
}

const RANK = { needs_input: 0, failed: 1 } as const;
export const sessionLabel = (s: SessionView): string => s.tmux ?? s.name ?? (s.project || s.id.slice(0, 8));

/**
 * Items waiting on the user: sessions needing input and failed sessions. Newest first within a rank. Finished turns are not here
 * any more: the Finished work queue (features/finished-work) keeps them until somebody has looked, instead of for 30 minutes.
 */
export function deriveNeeds(sessions: SessionView[], _events: CwEvent[], dismissed: ReadonlySet<string>, _now = Date.now()): NeedItem[] {
  const items: NeedItem[] = [];
  for (const s of sessions) {
    if (s.status === 'needs_input') {
      const at = s.needs?.at ?? s.since;
      items.push({ key: `need:${s.id}:${at}`, kind: 'needs_input', session: s, title: 'Needs your answer', message: s.needs?.message ?? s.activity, detail: s.needs?.detail, at });
    } else if (s.status === 'failed') {
      const at = s.lastError?.at ?? s.since;
      items.push({ key: `fail:${s.id}:${at}`, kind: 'failed', session: s, title: 'Stopped with an error', message: s.lastError?.message ?? s.activity, at });
    }
  }
  return items.filter((i) => !dismissed.has(i.key)).sort((a, b) => RANK[a.kind] - RANK[b.kind] || b.at - a.at);
}

/** The count shown in the page title and badge: things that actually block on the user. */
export const urgentCount = (items: NeedItem[]): number => items.length;

export function bannerText(s: SessionView): string {
  const msg = s.needs?.message ?? s.activity;
  const d = s.needs?.detail;
  // The message may show only a description of the command; include the exact command when it is missing.
  return `${sessionLabel(s)} needs you: ${msg}${d && !msg.includes(d) ? ` (${d})` : ''}`;
}
