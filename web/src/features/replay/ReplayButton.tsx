import type { SlotProps } from '../types';
import { addWindowTo } from '../../win/workbook';

/** The Conversation window's header button (slot conversation.header): opens a Replay window on this session's worksheet. */
export default function ReplayButton({ session }: SlotProps['conversation.header']) {
  return (
    <button className="btn sm ghost" data-testid="replay-open" title="Step through this session moment by moment (Replay window)" aria-label="Replay this session"
      onClick={() => { addWindowTo(session.id, 'replay'); }}>
      Replay
    </button>
  );
}
