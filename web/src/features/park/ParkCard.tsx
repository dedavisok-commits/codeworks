import { useState } from 'react';
import { Badge, Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Text } from '@fluentui/react-components';
import { askNote, fileText, SPEND, stateText } from './text';
import { parkBack, parkClear, parkSkip, parkStart, parkStatus, parkStop, usePark, type ParkStatus } from './usePark';

/**
 * Home's Park the fleet card (slot home.card): a button that opens a sheet of who will be asked and who is left alone and why,
 * and, once parked, each session's state with Skip for a straggler, Bring back and Clear. It acts only on a press.
 */
export default function ParkCard() {
  const { data, error, hidden, reload } = usePark();
  const [sheet, setSheet] = useState<ParkStatus['picked'] | null>(null);
  const [off, setOff] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!data) return error ? <Text size={200} role="status">Park the fleet: {error}</Text> : null;
  const ask = sheet?.ask ?? [];
  const leave = sheet?.leave ?? [];
  const state = data.state;
  const rows = state ? Object.values(state.rows) : [];
  if (!state && !data.counts.ask && !data.counts.leave) return null;
  const act = async (f: () => Promise<unknown>) => { setBusy(true); setErr(''); try { await f(); await reload(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const chosen = ask.filter((c) => !off[c.id]);
  const canBack = rows.some((r) => ['parked', 'gone', 'failed'].includes(r.state));
  return (
    <div data-testid="park-card" style={{ display: 'grid', gap: 8, padding: 12, border: '1px solid var(--colorNeutralStroke2)', borderRadius: 8 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Text weight="semibold" size={500}>Park the fleet</Text>
        {!state && <Button appearance="primary" disabled={busy || !data.counts.ask} data-testid="park-open" onClick={() => void act(async () => { const d = await parkStatus(hidden, true); setOff({}); setSheet(d.picked); })}>Park the fleet…</Button>}
        {!state && <Text size={200}>{data.counts.ask ? `${data.counts.ask} session${data.counts.ask === 1 ? '' : 's'} can be asked to stop at a safe point and write a handoff.` : 'No session can be asked right now.'}</Text>}
      </div>
      {state && (
        <>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={{ textAlign: 'left' }}>Session</th><th style={{ textAlign: 'left' }}>State</th><th style={{ textAlign: 'left' }}>Notes</th><th style={{ textAlign: 'left' }}><span style={{ position: 'absolute', left: -9999 }}>Actions</span></th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} data-testid="park-row">
                  <td><Text weight="semibold">{r.label}</Text> <Text size={200}>{r.project}</Text></td>
                  <td><Badge appearance="filled" color={r.state === 'failed' ? 'danger' : r.state === 'parked' || r.state === 'back' ? 'success' : 'informative'} data-testid="park-state">{stateText(r.state)}</Badge></td>
                  <td>
                    {r.state === 'parked' && <Text size={200} data-testid="park-file">{fileText(r.found)}{r.commitBranch ? `; asked to commit on ${r.commitBranch}` : ''}</Text>}
                    {r.state === 'waiting' && state.slow.includes(r.id) && <Text size={200} data-testid="park-slow">Still waiting after 10 minutes: it may be in a long command or waiting on a question. Wait, skip it, or look at it by hand.</Text>}
                    {r.why && <Text size={200} data-testid="park-why"> {r.why}</Text>}
                  </td>
                  <td>{r.state === 'waiting' && <Button size="small" disabled={busy} data-testid="park-skip" onClick={() => void act(() => parkSkip(r.id))}>Skip {r.label}</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button appearance="primary" disabled={busy || state.returning || !canBack} data-testid="park-back" onClick={() => void act(() => parkBack())}>Bring back</Button>
            <Button disabled={!state.returning} data-testid="park-stop" onClick={() => void act(() => parkStop())}>Stop</Button>
            <Button appearance="subtle" disabled={busy || state.returning} data-testid="park-clear" onClick={() => void act(() => parkClear())}>Clear the list</Button>
          </div>
          <Text size={200}>Bring back starts the sessions that ended, about {data.gapSeconds} seconds apart, and tells each to read its handoff file. {SPEND}</Text>
        </>
      )}
      {(err || error) && <Text size={200} role="alert">{err || error}</Text>}
      <Dialog open={!!sheet} onOpenChange={(_, d) => { if (!d.open) setSheet(null); }}>
        <DialogSurface data-testid="park-sheet" style={{ maxWidth: 720 }}>
          <DialogBody>
            <DialogTitle>Park these sessions?</DialogTitle>
            <DialogContent style={{ display: 'grid', gap: 8 }}>
              <Text>Each ticked session gets one request in its Up next list: stop at a safe point, write a handoff file and, where it is safe, commit its unfinished work on a branch of its own. {SPEND}</Text>
              {ask.map((c) => (
                <div key={c.id} data-testid="park-ask" style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
                  <Checkbox aria-label={`Park ${c.label}`} checked={!off[c.id]} onChange={(_, d) => setOff((o) => ({ ...o, [c.id]: !d.checked }))} />
                  <div><Text weight="semibold">{c.label}</Text> <Text size={200}>{c.project}, {c.status === 'working' ? 'working now (it will be asked when its turn ends)' : 'idle'}</Text><br /><Text size={200}>{askNote(c)}</Text>{c.mates.length > 0 && <Text size={200}> Also here: {c.mates.join(', ')}.</Text>}</div>
                </div>
              ))}
              {leave.length > 0 && <Text weight="semibold">Left alone</Text>}
              {leave.map((l) => <Text key={l.id} size={200} data-testid="park-left"><b>{l.label}</b>: {l.text}</Text>)}
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setSheet(null)}>Cancel</Button>
              <Button appearance="primary" disabled={!chosen.length || busy} data-testid="park-go" onClick={() => { const ids = chosen.map((c) => c.id); setSheet(null); void act(() => parkStart(ids, hidden)); }}>Park {chosen.length} session{chosen.length === 1 ? '' : 's'}</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
