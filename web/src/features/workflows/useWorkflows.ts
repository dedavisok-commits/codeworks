import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { isAnswer, type WorkflowsAnswer } from './text';

/** How often the section asks again while it is on screen. A workflow is listed only at a turn end, so a slow beat is enough. */
export const REFRESH_MS = 20_000;

/**
 * The server's answer (GET /api/workflows?session=), asked when the session changes or its helpers or state do, and then
 * every 20 s. An answer that isn't shaped like one, or an error (the feature was switched off), leaves nothing to draw.
 */
export function useWorkflows(session: string, nudge: string): WorkflowsAnswer | null {
  const [answer, setAnswer] = useState<WorkflowsAnswer | null>(null);
  // A new session starts with no answer; the same session asked again keeps its last answer until the new one arrives.
  useEffect(() => { setAnswer(null); }, [session]);
  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      try {
        const a = await api<unknown>(`/api/workflows?session=${encodeURIComponent(session)}`);
        if (!gone) setAnswer(isAnswer(a) ? a : null);
      } catch { if (!gone) setAnswer(null); }
      if (!gone) timer = setTimeout(() => void look(), REFRESH_MS);
    };
    void look();
    return () => { gone = true; clearTimeout(timer); };
  }, [session, nudge]);
  return answer;
}
