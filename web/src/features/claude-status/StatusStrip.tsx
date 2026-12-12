import type { SlotProps } from '../types';
import { lineFor } from './text';
import { useClaudeStatus } from './useClaudeStatus';

/**
 * Conversation window, under the header (slot conversation.strip): while the session ended in an API error, one plain line on
 * what Anthropic's status page says, or that the failure is about the account. Draws nothing for any other session, and for an
 * error that is neither (a bad request). It asks the server only while the session is in that state.
 */
export default function StatusStrip({ session }: SlotProps['conversation.strip']) {
  const failed = session.status === 'failed';
  const line = lineFor(useClaudeStatus(failed, session.id));
  if (!failed || !line) return null;
  return (
    <div
      role="status" data-testid="claude-status-line" data-tone={line.tone}
      style={{ margin: '4px 8px', padding: '4px 8px', borderRadius: 4, fontSize: 12, background: line.tone === 'problem' ? 'rgba(180,83,9,0.18)' : 'rgba(127,127,127,0.15)' }}
    >
      {line.full}
    </div>
  );
}
