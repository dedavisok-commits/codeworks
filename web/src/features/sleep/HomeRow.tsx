import { useState } from 'react';
import { Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Text, Tooltip } from '@fluentui/react-components';
import { Pin16Regular, Pin16Filled } from '@fluentui/react-icons';
import type { SlotProps } from '../types';
import { asleepTitle } from './text';
import { sleepNow, sleepPin, sleepStatus, sleepWake, usePins } from './useSleep';

/**
 * Home's session row (slot home.sessionRow). A running session of this box gets Sleep now (it first says exactly what it will do,
 * or why it can't) and a pin that keeps it awake; a sleeping one shows Asleep and a Wake button.
 */
export default function HomeRow({ session }: SlotProps['home.sessionRow']) {
  const { pins, waiting, set } = usePins();
  const [ask, setAsk] = useState<{ text: string; can: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const act = async (f: () => Promise<unknown>) => { setBusy(true); setErr(''); try { await f(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };

  if (session.asleep) {
    return (
      <span data-testid="sleep-asleep" style={{ marginLeft: 6, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <Tooltip relationship="description" content={asleepTitle(session.asleep.at, !!session.asleep.auto)}><Badge appearance="tint" color="informative" data-testid="sleep-badge">Asleep</Badge></Tooltip>
        {waiting.includes(session.id) && <Tooltip relationship="description" content="A job is due in Up next, but you did not line it up from your own browser, so nothing starts until you press Wake."><Badge appearance="filled" color="warning" data-testid="sleep-waiting">Job waiting to wake it</Badge></Tooltip>}
        <Button size="small" appearance="primary" disabled={busy} data-testid="sleep-wake" onClick={() => void act(() => sleepWake(session.id))}>Wake</Button>
        {err && <Text size={200} role="alert" style={{ color: 'var(--colorPaletteRedForeground1)' }}>{err}</Text>}
      </span>
    );
  }
  if (!session.tmux || session.host || session.status === 'done') return null;
  const pinned = pins.includes(session.id);
  return (
    <span style={{ marginLeft: 6, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <Tooltip relationship="label" content={pinned ? 'Pinned awake: the timer never puts it to sleep. Click to unpin.' : 'Pin awake: the timer never puts it to sleep.'}>
        <Button size="small" appearance="subtle" icon={pinned ? <Pin16Filled /> : <Pin16Regular />} data-testid="sleep-pin" aria-pressed={pinned} disabled={busy}
          onClick={() => void act(async () => { const r = await sleepPin(session.id, !pinned); set(r.pinned); })} />
      </Tooltip>
      <Button size="small" disabled={busy} data-testid="sleep-now" onClick={() => void act(async () => { const s = (await sleepStatus(session.id)).session; setAsk({ text: s?.text ?? 'Could not check.', can: !!s?.canSleep }); })}>Sleep</Button>
      {err && <Text size={200} role="alert" style={{ color: 'var(--colorPaletteRedForeground1)' }}>{err}</Text>}
      <Dialog open={!!ask} onOpenChange={(_, d) => { if (!d.open) setAsk(null); }}>
        <DialogSurface data-testid="sleep-confirm">
          <DialogBody>
            <DialogTitle>{ask?.can ? 'Put this session to sleep?' : 'It stays awake'}</DialogTitle>
            <DialogContent><Text>{ask?.text}</Text></DialogContent>
            <DialogActions>
              <Button onClick={() => setAsk(null)}>{ask?.can ? 'Cancel' : 'Close'}</Button>
              {ask?.can && <Button appearance="primary" data-testid="sleep-confirm-yes" onClick={() => { setAsk(null); void act(() => sleepNow(session.id)); }}>Sleep now</Button>}
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </span>
  );
}
