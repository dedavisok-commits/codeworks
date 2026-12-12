import { useState } from 'react';
import { Button, Text } from '@fluentui/react-components';
import { fuelRaise, type FuelStatus, type Target } from './useFuel';

/**
 * The Raise buttons for one ceiling: ten more points, or lifted until the 5-hour window resets. Both are the person's own
 * action: the server refuses them from a Claude session, and its plain refusal shows under the buttons.
 */
export function Raise({ target, onDone, label }: { target: Target; onDone(s: FuelStatus): void; label: string }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState('');
  const go = async (mode: 'step' | 'lift') => {
    setBusy(true);
    try { const r = await fuelRaise(target, mode); setSaid(r.said); onDone(r); } catch (e) { setSaid((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Button size="small" appearance="primary" disabled={busy} data-testid="fuel-raise-step" aria-label={`Raise ${label} by 10 points`} onClick={() => void go('step')}>Raise by 10 points</Button>
        <Button size="small" disabled={busy} data-testid="fuel-raise-lift" aria-label={`Lift ${label} until the window resets`} onClick={() => void go('lift')}>Lift until the window resets</Button>
      </div>
      {said && <Text size={200} role="status" data-testid="fuel-said">{said}</Text>}
    </div>
  );
}
