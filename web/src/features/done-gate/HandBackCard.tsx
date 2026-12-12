import { Button, MessageBar, MessageBarActions, MessageBarBody, MessageBarTitle } from '@fluentui/react-components';
import type { SlotProps } from '../types';
import { DID_NOT_FINISH_WORD, NEEDS_APPROVAL_WORD, agoText } from './text';
import { useDone } from './useDone';

/**
 * The card at the top of the Conversation window when the Done gate handed a turn of this session back (it was sent back its
 * approved number of times and the checks still fail). It says what still fails; Accept anyway records that the person took
 * it as it is. It goes when the checks pass, or when it is accepted.
 */
export function HandBackCard({ session }: SlotProps['conversation.topCard']) {
  const { status, busy, act } = useDone({ session: session.id }, { slowMs: 10000 });
  const hb = status?.handBack;
  if (!status || !hb || hb.sessionId !== session.id) return null;
  return (
    <MessageBar intent="warning" role="group" aria-label="Done gate hand-back" data-testid="done-handback-card">
      <MessageBarBody>
        {hb.kind === 'did-not-finish' ? (
          <>
            <MessageBarTitle>Done gate: the checks did not finish</MessageBarTitle>
            {agoText(hb.at)}. {DID_NOT_FINISH_WORD} {hb.failing.join('; ')}. The details are in the Plan window, Done tab.
          </>
        ) : hb.kind === 'needs-approval' ? (
          <>
            <MessageBarTitle>Done gate: needs your approval again</MessageBarTitle>
            {agoText(hb.at)}. {NEEDS_APPROVAL_WORD} {hb.failing.join('; ')}. Nothing was checked this turn. Read the change in the Plan window, Done tab, and approve it there.
          </>
        ) : (
          <>
            <MessageBarTitle>Done gate: handed back to you</MessageBarTitle>
            {agoText(hb.at)}. Claude was sent back {hb.tries} {hb.tries === 1 ? 'time' : 'times'} and these still fail: {hb.failing.join('; ')}. The details are in the Plan window, Done tab.
          </>
        )}
      </MessageBarBody>
      {hb.kind === 'did-not-finish' && (
        <MessageBarActions>
          <Button size="small" disabled={busy} onClick={() => void act('dismiss')}>Dismiss</Button>
        </MessageBarActions>
      )}
      {(!hb.kind || hb.kind === 'failing') && (
        <MessageBarActions>
          <Button size="small" disabled={busy} onClick={() => void act('accept', { note: 'accepted from the Conversation window' })}>Accept anyway</Button>
        </MessageBarActions>
      )}
    </MessageBar>
  );
}
