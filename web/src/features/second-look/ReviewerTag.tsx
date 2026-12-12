import { useEffect, useState } from 'react';
import { Text } from '@fluentui/react-components';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';

const EVERY_MS = 15_000;
let ids = new Set<string>();
const watchers = new Set<(s: Set<string>) => void>();
let timer: ReturnType<typeof setInterval> | null = null;

async function refresh(): Promise<void> {
  try {
    const r = await api<{ sessions?: unknown }>('/api/second-look/reviewers');
    ids = new Set(Array.isArray(r?.sessions) ? r.sessions.filter((x): x is string => typeof x === 'string') : []);
    watchers.forEach((w) => w(ids));
  } catch { /* the marks stay as they were */ }
}

/** The ids of the sessions Second look started, from CodeWorks' private records (never from a session's name). One shared request for every tab. */
function useReviewerIds(): Set<string> {
  const [now, setNow] = useState(ids);
  useEffect(() => {
    watchers.add(setNow);
    if (!timer) timer = setInterval(() => { void refresh(); }, EVERY_MS);
    void refresh();
    return () => {
      watchers.delete(setNow);
      if (!watchers.size && timer) { clearInterval(timer); timer = null; }
    };
  }, []);
  return now;
}

/** On a worksheet tab (slot worksheet.tab): marks a session that Second look started, which only reads and reports. Nothing for any other session. */
export default function ReviewerTag({ session }: SlotProps['worksheet.tab']) {
  const reviewers = useReviewerIds();
  if (!session?.id || !reviewers.has(session.id)) return null;
  return <Text size={100} title="A second look: a fresh reviewer that only reads and reports. It cannot edit or run anything." data-testid="reviewer-tag">reviewer</Text>;
}
