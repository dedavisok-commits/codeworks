import { useState } from 'react';
import { Button, Popover, PopoverSurface, PopoverTrigger, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { useApp, type AccountLimits } from '../../store/app';
import type { SessionView } from '../../lib/types';

/**
 * The one small mark a projector keeps: a dot that goes amber and then red as the 5-hour usage window runs down,
 * with no number and no account name. Pressing it offers "Stop this turn", so a lesson does not run the account dry in front
 * of the room. The reading can be minutes old (it arrives when Claude finishes a turn, and every few minutes otherwise), and
 * the dot says so. Stop is the Escape key the Conversation window's own Stop button sends: it ends the current turn and may cut
 * a running command; it is never automatic.
 */
export type Fuel = 'unknown' | 'ok' | 'low' | 'out';

/** Amber from 70% used, red from 90% (the top bar's meters), grey while the reading is missing or its window has already reset. */
export function fuelOf(l: AccountLimits | null | undefined, now = Date.now()): Fuel {
  const w = l?.fiveHour;
  if (!w || typeof w.percent !== 'number') return 'unknown';
  const resets = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
  if (Number.isFinite(resets) && resets <= now) return 'unknown';
  return w.percent >= 90 ? 'out' : w.percent >= 70 ? 'low' : 'ok';
}

const COLOR: Record<Fuel, string> = { unknown: '#94a3b8', ok: '#22c55e', low: '#f59e0b', out: '#ef4444' };
const WORD: Record<Fuel, string> = { unknown: 'not known', ok: 'plenty left', low: 'running down', out: 'nearly out' };

export default function PauseMark({ session }: { session: SessionView | undefined }) {
  const limits = useApp((a) => a.limits);
  const byAccount = useApp((a) => a.limitsByAccount);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState('');
  const mine = session?.account === '2' ? byAccount['2'] : byAccount['1'] ?? limits;
  const fuel = fuelOf(mine);
  const canStop = !!session?.tmux && session.status === 'working';
  const stop = async () => {
    if (!session?.tmux) return;
    setErr('');
    try { await api(`/api/sessions/${encodeURIComponent(session.tmux)}/keys`, { body: { keys: ['Escape'] } }); setOpen(false); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <Popover open={open} onOpenChange={(_, d) => setOpen(d.open)} positioning="below-end" withArrow>
      <PopoverTrigger disableButtonEnhancement>
        <button type="button" data-testid="present-pause" data-fuel={fuel} aria-label={`Usage left: ${WORD[fuel]}. This reading may be minutes old. Press for Stop this turn.`}
          title="Usage left. This may be minutes old." style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 26, borderRadius: 13, border: 'none', background: 'transparent', cursor: 'pointer' }}>
          <span aria-hidden style={{ width: 12, height: 12, borderRadius: 6, background: COLOR[fuel], display: 'inline-block' }} />
        </button>
      </PopoverTrigger>
      <PopoverSurface>
        <div style={{ display: 'grid', gap: 8, maxWidth: 260 }}>
          <Text size={200}>Usage left: {WORD[fuel]}. This may be minutes old.</Text>
          <Button size="small" appearance="primary" disabled={!canStop} data-testid="present-stop" onClick={() => void stop()}>Stop this turn</Button>
          <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>Stops what Claude is doing now. A command that is running may be cut off.</Text>
          {err && <Text size={200} role="alert" style={{ color: tokens.colorPaletteRedForeground1 }}>{err}</Text>}
        </div>
      </PopoverSurface>
    </Popover>
  );
}
