import { useState } from 'react';
import { Button, MessageBar, MessageBarBody } from '@fluentui/react-components';
import { api, ApiError } from '../../lib/api';

/**
 * Whether a failed start was tmux refusing it ("server exited unexpectedly": tmux stuck shutting down, server/src/services/
 * tmuxHeal.ts). The server marks it with the code 'tmux-stuck'; the words themselves count too (an older server).
 */
export function isTmuxStuck(e: unknown): boolean {
  if (e instanceof ApiError && e.code === 'tmux-stuck') return true;
  return /server exited unexpectedly/i.test((e as Error | null)?.message ?? '');
}

/** What POST /api/tmux/repair answers. */
export interface TmuxRepairAnswer { fixed: boolean; stuck: boolean; message: string; endedClients: number; serverEnded: boolean }

/**
 * The Fix tmux button, shown under New session's error when tmux refused the start. It asks CodeWorks' own server to
 * repair its tmux (no Claude session is needed, so it works when none can start), then says in plain words what was done.
 * After a repair that worked, Start session tries again.
 */
export function FixTmux() {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<TmuxRepairAnswer | null>(null);
  const [failed, setFailed] = useState('');
  const fix = async () => {
    setBusy(true); setFailed(''); setAnswer(null);
    try { setAnswer(await api<TmuxRepairAnswer>('/api/tmux/repair', { body: {} })); }
    catch (e) { setFailed((e as Error).message || "Couldn't reach CodeWorks to repair tmux."); }
    finally { setBusy(false); }
  };
  return (
    <div data-testid="ns-fix-tmux" style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-start' }}>
      <Button appearance="primary" disabled={busy} onClick={() => void fix()} data-testid="ns-fix-tmux-button">{busy ? 'Fixing tmux…' : 'Fix tmux'}</Button>
      {answer && (
        <MessageBar intent={answer.fixed ? 'success' : 'warning'} data-testid="ns-fix-tmux-result">
          <MessageBarBody>{answer.message}{answer.fixed ? ' Press Start session to try again.' : ''}</MessageBarBody>
        </MessageBar>
      )}
      {failed && <MessageBar intent="error" data-testid="ns-fix-tmux-result"><MessageBarBody>{failed}</MessageBarBody></MessageBar>}
    </div>
  );
}
