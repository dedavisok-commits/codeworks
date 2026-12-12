import { useEffect, useState } from 'react';
import { Button, Spinner } from '@fluentui/react-components';
import { Speaker216Regular, Stop16Regular } from '@fluentui/react-icons';
import { readAloud, readingKey, stopReading, useReading } from '../../lib/speech';

/** "Read aloud" beside "Copy message": Piper on this server reads Claude's message (code blocks are skipped). */
export default function ReadAloudButton({ id, text }: { id: string; text: string }) {
  const phase = useReading(id);
  const [err, setErr] = useState('');
  // Closing the window stops its reading.
  useEffect(() => () => { if (readingKey() === id) stopReading(); }, [id]);
  const click = () => {
    if (phase) { stopReading(); return; }
    setErr('');
    readAloud(id, text).catch((e) => { setErr((e as Error).message || "Couldn't read it"); setTimeout(() => setErr(''), 4000); });
  };
  return (
    <Button size="small" appearance="subtle" data-testid="read-aloud" style={{ minWidth: 0 }}
      title={err || (phase ? 'Stop reading' : "Read Claude's message aloud (code blocks are skipped)")}
      icon={phase === 'loading' ? <Spinner size="extra-tiny" /> : phase === 'playing' ? <Stop16Regular /> : <Speaker216Regular />}
      onClick={(e) => { e.stopPropagation(); click(); }}>
      {err ? "Couldn't read" : phase === 'loading' ? 'Starting…' : phase === 'playing' ? 'Stop reading' : 'Read aloud'}
    </Button>
  );
}

