import { useState } from 'react';
import { Button, Field, Input, Text } from '@fluentui/react-components';
import type { SlotProps } from '../types';
import { Raise } from './Raise';
import { HONEST, parseCeiling, standingLine } from './text';
import { fuelSet, useFuel } from './useFuel';

/**
 * The Hard fuel stop's section in the Up next window (slot upnext.section): this session's ceiling and the account's, with
 * Raise while one is reached, and a box to set or remove this session's ceiling. The hold itself shows with the other holds.
 */
export default function UpNextSection({ session }: SlotProps['upnext.section']) {
  const { status, error, set } = useFuel(session.id);
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  if (!status) return error ? <Text size={200} role="status">Fuel stop: {error}</Text> : null;
  const acct = status.accounts.find((a) => a.id === (session.account ?? '1')) ?? status.accounts[0];
  const mine = status.session;
  const save = async (value: number | null) => {
    setErr('');
    try { set(await fuelSet({ scope: 'session', sessionId: session.id }, value)); setText(''); } catch (e) { setErr((e as Error).message); }
  };
  const n = parseCeiling(text);
  return (
    <div style={{ display: 'grid', gap: 6 }} data-testid="fuel-upnext">
      <Text weight="semibold">Fuel stop</Text>
      <Text size={200} data-testid="fuel-account-line">Account: {acct?.ceiling === null ? 'no ceiling.' : standingLine(acct?.standing ?? null)}</Text>
      {acct?.standing?.state === 'over' && <Raise target={{ scope: 'account', account: acct.id }} onDone={set} label="the account" />}
      <Text size={200} data-testid="fuel-session-line">This session: {mine?.rise ? standingLine(mine.standing) || mine.text : 'no ceiling of its own.'}</Text>
      {mine?.standing?.state === 'over' && <Raise target={{ scope: 'session', sessionId: session.id }} onDone={set} label="this session" />}
      <div style={{ display: 'flex', gap: 6, alignItems: 'end', flexWrap: 'wrap' }}>
        <Field label="Ceiling for this session (points of the 5-hour limit)" validationState={err ? 'error' : 'none'} validationMessage={err || undefined}>
          <Input type="number" min={1} max={100} value={text} data-testid="fuel-session-box" onChange={(_, d) => setText(d.value)} />
        </Field>
        <Button size="small" appearance="primary" disabled={n === null} data-testid="fuel-session-set" onClick={() => void save(n)}>Set</Button>
        {mine?.rise ? <Button size="small" data-testid="fuel-session-clear" onClick={() => void save(null)}>Remove</Button> : null}
      </div>
      <Text size={100} style={{ opacity: 0.8 }}>{HONEST}</Text>
    </div>
  );
}
