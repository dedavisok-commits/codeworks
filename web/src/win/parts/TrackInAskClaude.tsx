import { useState } from 'react';
import { Button, Text } from '@fluentui/react-components';
import { ChatBubblesQuestion16Regular } from '@fluentui/react-icons';
import { askAdd, type AskClaudeQuestion } from './askClaude';
import { questionOf, setTracked, trackedAs, type SentMsg } from './sentWaiting';

/**
 * "Track in Ask AI" under a question the owner sent from the Conversation window: puts it on the session's Ask AI
 * list (the same add call as the Ask AI window's Ask), so CodeWorks keeps handing it to Claude until it is
 * answered. Once there it says "In Ask AI as q4". Imported by views.tsx directly, so it must not import views.tsx.
 */
export default function TrackInAskClaude({ sessionId, entry, list, color, errorColor }: {
  sessionId: string; entry: SentMsg; list: readonly AskClaudeQuestion[] | null | undefined; color: string; errorColor: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const qid = trackedAs(entry, list);
  if (qid) {
    return <Text size={100} style={{ color }} data-testid="sent-tracked" title="CodeWorks keeps handing it to Claude until it is answered; the answer shows in the Ask AI window">{`In Ask AI as ${qid}`}</Text>;
  }
  const track = async () => {
    setBusy(true); setError('');
    try { setTracked(sessionId, entry.id, (await askAdd(sessionId, questionOf(entry.text))).question.id); }
    catch (e) { setError(`Couldn't add it: ${(e as Error).message}`); }
    finally { setBusy(false); }
  };
  return (
    <>
      <Button size="small" appearance="transparent" icon={<ChatBubblesQuestion16Regular />} disabled={busy} style={{ color, minWidth: 0, padding: '0 4px' }}
        data-testid="sent-track" title="Add this question to the Ask AI list, so Claude can't drop it: CodeWorks hands it to Claude after its next step and reminds it until it is answered"
        onClick={() => void track()}>Track in Ask AI</Button>
      {error && <Text size={100} role="status" style={{ color: errorColor }} data-testid="sent-track-error">{error}</Text>}
    </>
  );
}
