import { useEffect, useRef, useState } from 'react';
import { Button, Spinner, makeStyles } from '@fluentui/react-components';
import { Mic20Regular } from '@fluentui/react-icons';
import { startRecording, transcribe, type Recording } from '../../lib/speech';

/** Longest recording; it stops by itself here (the server cuts at 5 minutes too). */
const MAX_MS = 5 * 60_000;

const useStyles = makeStyles({
  dot: {
    display: 'inline-block', width: '10px', height: '10px', borderRadius: '50%', background: '#dc2626', marginRight: '6px',
    animationName: { '0%': { opacity: 1, transform: 'scale(1)' }, '50%': { opacity: 0.35, transform: 'scale(0.75)' }, '100%': { opacity: 1, transform: 'scale(1)' } },
    animationDuration: '1s', animationIterationCount: 'infinite',
  },
  rec: { color: '#dc2626', fontVariantNumeric: 'tabular-nums' },
});

/**
 * Dictation: click to talk, click again to stop. The words go to `onText` (the message box); nothing is sent.
 * Transcription runs on this server (whisper.cpp), so the audio never leaves the box.
 */
export default function MicButton({ sessionId, onText, onError }: { sessionId: string; onText: (text: string) => void; onError: (msg: string) => void }) {
  const s = useStyles();
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'transcribing'>('idle');
  const [secs, setSecs] = useState(0);
  const rec = useRef<Recording | null>(null);
  const timer = useRef<number | null>(null);
  const alive = useRef(true);

  const clearTimer = () => { if (timer.current !== null) { window.clearInterval(timer.current); timer.current = null; } };
  useEffect(() => () => { alive.current = false; clearTimer(); rec.current?.cancel(); rec.current = null; }, []);

  const finish = async () => {
    const r = rec.current;
    if (!r) return;
    rec.current = null;
    clearTimer();
    setPhase('transcribing');
    try {
      const clip = await r.stop();
      const text = await transcribe(clip, sessionId);
      if (!alive.current) return;
      if (text) onText(text); else onError("Didn't catch any words. Try again a little closer to the mic.");
    } catch (e) {
      if (alive.current) onError((e as Error).message || 'Dictation failed');
    } finally {
      if (alive.current) setPhase('idle');
    }
  };

  const start = async () => {
    onError('');
    setPhase('starting');
    try {
      const r = await startRecording();
      if (!alive.current) { r.cancel(); return; }
      rec.current = r;
      const t0 = Date.now();
      setSecs(0);
      setPhase('recording');
      timer.current = window.setInterval(() => {
        const ms = Date.now() - t0;
        setSecs(Math.floor(ms / 1000));
        if (ms >= MAX_MS) void finish();
      }, 250);
    } catch (e) {
      setPhase('idle');
      onError((e as Error).message);
    }
  };

  const mmss = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  return phase === 'recording' ? (
    <Button data-testid="mic-button" aria-pressed title="Click to stop. Your words go in the message box; nothing is sent." onClick={() => void finish()}>
      <span className={s.dot} /><span className={s.rec}>{mmss}</span>&nbsp;Stop
    </Button>
  ) : (
    <Button data-testid="mic-button" icon={phase === 'idle' ? <Mic20Regular /> : <Spinner size="extra-tiny" />} disabled={phase !== 'idle'}
      title="Dictate: click, talk, click again. The words go in the message box for you to edit; nothing is sent."
      onClick={() => void start()}>
      {phase === 'transcribing' ? 'Transcribing…' : phase === 'starting' ? 'Mic…' : 'Dictate'}
    </Button>
  );
}
