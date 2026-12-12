import { useState } from 'react';
import { Button, Text, makeStyles, tokens } from '@fluentui/react-components';
import { DocumentArrowRight20Regular } from '@fluentui/react-icons';
import { useApp } from '../../store/app';
import type { SessionView } from '../../lib/types';
import { fmtTime } from './askClaude';
import { fileName, handoffStage, startFromHandoff } from './handoff';
import { HandoffText } from './HandoffPicker';
import { openSheet } from './actions';
import { sessionLabel } from '../Shell';
import { SCREEN } from '../screens/protocol';

const useStyles = makeStyles({
  bar: { display: 'grid', gap: '6px', padding: '8px 12px', borderTop: `1px solid ${tokens.colorNeutralStroke2}`, borderLeft: '4px solid #7c3aed', background: tokens.colorNeutralBackground2 },
  row: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  muted: { color: tokens.colorNeutralForeground3 },
});

/** Why a ready fresh handoff hasn't cleared the session yet (services/handoffFresh.ts FreshWaiting), in plain words. */
const WAITING_WHY = {
  draft: "there's unsent text in Claude's input line. Send it or clear it and the session clears right after.",
  dialog: 'Claude is asking you something. Answer it and the session clears right after.',
  input: "Claude's input line isn't showing yet (Claude may be busy). It clears as soon as the line is empty.",
} as const;

/**
 * Handoff in one flow, in the Conversation window above the message box: after Handoff, "waiting for Claude to write"
 * the file it named; once the file is there, "Handoff written · Start the new session" (Home, with New session filled in
 * from this session); once a session started from it, a link to that one. Nothing while no handoff was asked for.
 * "Continue here, fresh": the same, except that CodeWorks clears this very session itself ("Handoff written — clearing and
 * continuing here…", then "Continued fresh in this session"), and no new session is offered unless that failed.
 */
export function HandoffBanner({ session }: { session: SessionView }) {
  const s = useStyles();
  const [showing, setShowing] = useState(false);
  const next = useApp((a) => (session.handoff?.next ? a.sessions.find((x) => x.id === session.handoff!.next) : undefined));
  const stage = handoffStage(session);
  const h = session.handoff;
  if (!stage || !h) return null;
  const name = fileName(h.file);
  const fresh = h.mode === 'fresh';
  if (stage === 'asked') {
    return (
      <div className={s.bar} data-testid="handoff-banner" data-stage="asked" data-mode={fresh ? 'fresh' : undefined}>
        <Text size={200} className={s.muted}>Handoff asked at {fmtTime(h.askedAt)} · waiting for Claude to write {name}{fresh ? ', then this session clears and continues here' : ''}</Text>
      </div>
    );
  }
  // Continue here, fresh went through: this very session was cleared and carries on from the file.
  if (stage === 'continued' && h.fresh?.state === 'done') {
    return (
      <div className={s.bar} data-testid="handoff-banner" data-stage="continued" data-mode="fresh">
        <div className={s.row}>
          <DocumentArrowRight20Regular style={{ color: '#7c3aed' }} />
          <Text size={200}>Continued fresh in this session</Text>
          <Text size={200} className={s.muted} style={{ flex: 1, minWidth: 0 }}>{fmtTime(h.fresh.at)} · {name}</Text>
        </div>
      </div>
    );
  }
  if (stage === 'continued') {
    return (
      <div className={s.bar} data-testid="handoff-banner" data-stage="continued">
        <div className={s.row}>
          <Text size={200}>Handed off: carried on in {next ? sessionLabel(next) : 'a new session'}. End this one on Home once you're done with it.</Text>
          {next?.tmux && <Button size="small" appearance="subtle" onClick={() => void openSheet({ sessionId: next.id, tmux: next.tmux, cwd: next.cwd })}>Open it</Button>}
        </div>
      </div>
    );
  }
  // Fresh and still on its way: CodeWorks clears the session itself once Claude's turn has ended. If it couldn't, the
  // reason is shown and the new-session way below stays open.
  const clearing = fresh && h.fresh?.state !== 'failed';
  return (
    <div className={s.bar} data-testid="handoff-banner" data-stage="written" data-mode={fresh ? 'fresh' : undefined}>
      <div className={s.row}>
        <DocumentArrowRight20Regular style={{ color: '#7c3aed' }} />
        {clearing
          ? <Text weight="semibold" data-testid="handoff-clearing">{h.fresh?.state === 'waiting' ? 'Handoff written — waiting to clear' : 'Handoff written — clearing and continuing here…'}</Text>
          : <Text weight="semibold">Handoff written</Text>}
        <Text size={200} className={s.muted} style={{ flex: 1, minWidth: 0 }}>{fmtTime(h.writtenAt!)} · {name}</Text>
        <Button size="small" aria-expanded={showing} onClick={() => setShowing((v) => !v)}>{showing ? 'Hide' : 'Show'}</Button>
        {/* Sessions start on Home, which only the main screen has (an extra screen shows worksheets). */}
        {!clearing && <Button size="small" appearance="primary" data-testid="handoff-start" disabled={SCREEN > 1} onClick={() => startFromHandoff(session)}
          title={SCREEN > 1 ? 'Sessions start on Home: use this button on the main screen' : 'Opens New session on Home, filled in from this session: its folder, model, effort, mode and Remote Control, with the handoff as the first message'}>
          Start the new session
        </Button>}
      </div>
      {fresh && h.fresh?.state === 'waiting' && (
        <Text size={200} data-testid="handoff-fresh-waiting" className={s.muted}>
          Waiting: {WAITING_WHY[h.fresh.waiting ?? 'input']}
        </Text>
      )}
      {fresh && h.fresh?.state === 'failed' && (
        <Text size={200} data-testid="handoff-fresh-failed" style={{ color: tokens.colorPaletteRedForeground1 }}>
          Couldn't continue here: {h.fresh.why ?? 'the session was not cleared.'} You can still start a new session from the file.
        </Text>
      )}
      {showing && <HandoffText path={h.file} />}
    </div>
  );
}
