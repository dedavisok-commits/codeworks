import { useEffect, useRef, useState } from 'react';
import { Button, Spinner } from '@fluentui/react-components';
import { ArrowUndo20Regular, Sparkle20Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useExam } from '../../features/exam-mode/useExam';

export const REWRITE_HINT = 'Rewrite: Claude rewrites what is in the box more clearly and puts it back here for you to edit, send or revert. Nothing is sent.';
export const REVERT_HINT = 'Revert: put back your own words from before your first Rewrite. Edits you made to the rewrite are dropped too.';
export const REWRITE_STALE = 'Your text changed while it was being rewritten, so it was left as is. Press Rewrite again.';
export const REWRITE_SAME = 'Claude found nothing to change: your text is already clear.';

/**
 * Rewrite and Revert, above Dictate in the message box's send column.
 * Rewrite sends only the box's text to the server (POST /api/sessions/:id/rewrite, services/promptRewrite.ts) and hands the
 * answer back with the text it was made from; nothing is ever sent to the session. The box stays his while it runs: an answer
 * for text that has changed since (typed, dictated, dropped, sent) is dropped, with a note unless the box is empty now.
 * Hidden while an exam is on (Exam mode): it is one more way to ask Claude. Revert works on his own words, so it stays.
 * Neither takes the cursor out of the box, so a tablet's on-screen keyboard stays up.
 */
export default function RewriteButton({ sessionId, text, getText, short, canRevert, onRewritten, onRevert, onNote }: {
  sessionId: string; text: string;
  /** The box's text right now (read when the answer comes back, not when it was asked). */ getText: () => string;
  short: boolean; canRevert: boolean;
  onRewritten: (from: string, rewrite: string) => void; onRevert: () => void; onNote: (msg: string) => void;
}) {
  const exam = useExam();
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  // The request goes with the button: a reload or a closed window stops the run on the server too (it frees the session).
  const ask = useRef<AbortController | null>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; ask.current?.abort(); }; }, []);
  // A note this button put up: the next press clears it, and leaves anyone else's note (a "Not sent: …") alone.
  const ownNote = useRef(false);
  const note = (msg: string) => { ownNote.current = !!msg; onNote(msg); };
  const keepFocus = (e: React.MouseEvent) => e.preventDefault(); // keep the cursor (and a tablet's keyboard) in the box

  const rewrite = async () => {
    const from = getText();
    if (busy || !from.trim()) return;
    setBusy(true);
    if (ownNote.current) note('');
    const ac = new AbortController();
    ask.current = ac;
    try {
      const r = await api<{ text?: unknown }>(`/api/sessions/${encodeURIComponent(sessionId)}/rewrite`, { body: { text: from }, signal: ac.signal });
      if (!alive.current) return;
      if (typeof r?.text !== 'string' || !r.text.trim()) { note("Couldn't rewrite it: no rewrite came back. Your text was left as it was."); return; }
      const now = getText();
      if (now !== from) { if (now.trim()) note(REWRITE_STALE); return; } // sent or cleared meanwhile: dropped quietly
      // Nothing changed: his words stay his own (no CodeWorks mark), and he is told.
      if (r.text === from.trim()) note(REWRITE_SAME);
      else onRewritten(from, r.text);
    } catch (e) {
      if (alive.current) note((e as Error).message || "Couldn't rewrite it. Your text was left as it was.");
    } finally {
      if (ask.current === ac) ask.current = null;
      if (alive.current) setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', gap: 6 }}>
      {!exam && (
        <Button data-testid="composer-rewrite" aria-label="Rewrite" title={REWRITE_HINT} disabled={busy || !text.trim()} onMouseDown={keepFocus} onClick={() => void rewrite()}
          icon={busy ? <Spinner size="extra-tiny" /> : <Sparkle20Regular style={{ color: '#7c3aed' }} />} style={short ? undefined : { flex: 1 }}>
          {short ? undefined : busy ? 'Rewriting…' : 'Rewrite'}
        </Button>
      )}
      {canRevert && (
        <Button data-testid="composer-revert" aria-label="Revert" title={REVERT_HINT} onMouseDown={keepFocus} onClick={onRevert}
          icon={<ArrowUndo20Regular />}>
          {short ? undefined : 'Revert'}
        </Button>
      )}
    </div>
  );
}
