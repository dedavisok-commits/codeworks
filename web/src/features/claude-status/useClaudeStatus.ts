import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { isClaudeStatus, type ClaudeStatus } from './text';

/**
 * The server's answer (GET /api/claude-status), asked only while `ask` is true (a failed row or a retrying sign is on screen)
 * and then again every 60 s, the server's keep time. A quiet day asks nothing. `session`: one session's failure, or '' for
 * all. An answer that isn't shaped like one leaves nothing to draw. A failed ask (CodeWorks restarting, a network blip) keeps
 * the last answer, so a dismissed top-bar button isn't cleared and raised again by one bad minute.
 */
export function useClaudeStatus(ask: boolean, session = ''): ClaudeStatus | null {
  const [answer, setAnswer] = useState<ClaudeStatus | null>(null);
  useEffect(() => {
    // A new session (or none to ask about) starts with no answer: the last one was about another failure.
    setAnswer(null);
    if (!ask) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      try {
        const a = await api<unknown>(`/api/claude-status${session ? `?session=${encodeURIComponent(session)}` : ''}`);
        if (!gone) setAnswer(isClaudeStatus(a) ? a : null);
      } catch { /* keep the last answer */ }
      if (!gone) timer = setTimeout(() => void look(), 60_000);
    };
    void look();
    return () => { gone = true; clearTimeout(timer); };
  }, [ask, session]);
  return answer;
}
