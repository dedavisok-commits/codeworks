import type { SessionView } from '../../lib/types';
import PromptButtons from '../NeedsYou/PromptButtons';

/** Answers for permission prompts and questions, labelled from the real prompt. Shown only while the session needs you. */
export default function QuickBar({ tmux, session }: { tmux: string; session?: SessionView }) {
  const needs = session?.status === 'needs_input';
  return (
    <div className={`quickbar ${needs ? 'active' : ''}`} aria-label="Quick responses">
      <div className="quickbar-msg ellipsis" title={session?.needs?.detail ?? session?.needs?.message}>
        {needs ? <><strong>Claude is asking:</strong> {session?.needs?.message}</> : <span className="muted">Answers appear here when Claude asks you something.</span>}
      </div>
      <div className="quickbar-keys"><PromptButtons tmux={tmux} active={needs} compact /></div>
    </div>
  );
}
