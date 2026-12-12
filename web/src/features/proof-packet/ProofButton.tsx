import type { SlotProps } from '../types';
import { addWindowTo } from '../../win/workbook';

/** The Conversation window's header button (slot conversation.header): opens a Proof window on this session's worksheet. */
export default function ProofButton({ session }: SlotProps['conversation.header']) {
  if (session.host) return null;
  return (
    <button className="btn sm ghost" data-testid="proof-open" title="Gather this session's evidence: what wasn't verified, test runs, pictures, a recording, the changes" aria-label="Open the Proof window for this session"
      onClick={() => { addWindowTo(session.id, 'proof'); }}>
      Proof
    </button>
  );
}
