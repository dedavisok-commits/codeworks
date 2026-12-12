import type { SlotProps } from '../types';
import { COST_WORDS, INBOUND_WORDS, useMail } from './mail';
import { MailLine } from './MailStrip';

/**
 * Status & helpers' Session mail section (slot status.section): what this session was started with for notes from other
 * sessions, the cost warning, and the newest 50 notes it sent or received in the last 30 days (first lines only, masked;
 * the server lists no more than that: server/src/features/session-mail/mail.ts MAX_LISTED).
 */
export default function MailSection({ session }: SlotProps['status.section']) {
  const mail = useMail(session.id, !!session.host);
  if (session.host) return null;
  const now = Date.now();
  return (
    <section data-testid="mail-section" aria-label="Session mail" style={{ display: 'grid', gap: 4 }}>
      <b>Session mail</b>
      {!mail ? <span>Reading…</span> : (
        <>
          <span data-testid="mail-section-inbound">Notes from other sessions: {INBOUND_WORDS[mail.inbound]}{mail.automatic ? ' (always, for sessions machines run and helper copies under .claude/worktrees/)' : ''}.</span>
          <span style={{ opacity: 0.8 }}>{COST_WORDS}</span>
          {mail.messages.length
            ? <ul style={{ margin: 0, padding: 0, display: 'grid', gap: 2 }}>{mail.messages.map((m) => <MailLine key={m.id} m={m} me={session.id} now={now} />)}</ul>
            : <span data-testid="mail-none">No notes to or from other sessions in the last 30 days.</span>}
        </>
      )}
    </section>
  );
}
