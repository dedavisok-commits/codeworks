import { useState } from 'react';
import { Button, Text, Textarea } from '@fluentui/react-components';
import type { SlotProps } from '../types';
import { WAKE_COST } from './text';
import { sleepWake, usePins } from './useSleep';

/**
 * A strip at the top of the Conversation window of a sleeping session (slot conversation.strip): Wake, or write the message here and
 * "Wake and send", which starts the conversation again first and then types the message. It says the cost before the first wake.
 */
export default function Strip({ session }: SlotProps['conversation.strip']) {
  const { waiting } = usePins();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  if (!session.asleep) return null;
  const go = async (message?: string) => {
    setBusy(true); setNote('');
    try {
      const r = await sleepWake(session.id, message);
      if (r.warning) setNote(r.warning); else setText('');
    } catch (e) { setNote((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div data-testid="sleep-strip" style={{ display: 'grid', gap: 6, padding: '8px 10px', border: '1px solid var(--colorNeutralStroke2)', borderRadius: 6, margin: '6px 0' }}>
      <Text weight="semibold">This session is asleep</Text>
      <Text size={200}>Its memory is free and the conversation is on disk. {WAKE_COST}</Text>
      {waiting.includes(session.id) && <Text size={200} data-testid="sleep-strip-waiting" weight="semibold">A job is due in Up next, but it was not lined up from your own browser. Nothing starts until you press Wake.</Text>}
      <Textarea value={text} onChange={(_, d) => setText(d.value)} placeholder="Write a message to wake it with…" resize="vertical" data-testid="sleep-message" />
      <div style={{ display: 'flex', gap: 6 }}>
        <Button appearance="primary" disabled={busy} data-testid="sleep-strip-wake" onClick={() => void go()}>Wake</Button>
        <Button disabled={busy || !text.trim()} data-testid="sleep-strip-send" onClick={() => void go(text)}>Wake and send</Button>
      </div>
      {note && <Text size={200} role="alert" data-testid="sleep-note">{note}</Text>}
    </div>
  );
}
