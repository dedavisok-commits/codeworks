import { useMemo, useState } from 'react';
import { Badge, Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Text } from '@fluentui/react-components';
import { usageLine, agoText, CAUSE_TEXT, conversationText, COST_NOTE, MAX_RESUME, tokensText, wasText, willDo } from './text';
import { recoveryDismiss, recoveryResume, recoveryStop, useRecovery, type RecoveryRow } from './useRecovery';

/**
 * Home's Recovery card (slot home.card): shown only while sessions were lost together with their tmux session. Every row says
 * what the session was doing, how big its conversation is and what is running in its folder; the person ticks some or presses
 * Resume all, is told exactly what will happen, and confirms. Nothing resumes by itself.
 */
export default function RecoveryCard() {
  const { data, error, reload } = useRecovery();
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [ask, setAsk] = useState<{ rows: RecoveryRow[]; left: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const rows = data?.rows ?? [];
  const can = (r: RecoveryRow) => !r.noConversation;
  const ticked = useMemo(() => rows.filter((r) => can(r) && picked[r.id]), [rows, picked]);
  const all = useMemo(() => rows.filter((r) => can(r) && !r.helper), [rows]);
  const batch = data?.batch ?? null;
  if (!data || (!rows.length && !batch?.running)) return error ? <Text size={200} role="status">Recovery: {error}</Text> : null;
  const act = async (f: () => Promise<unknown>) => { setBusy(true); setErr(''); try { await f(); await reload(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const total = (list: RecoveryRow[]) => list.reduce((n, r) => n + (r.tokens ?? 0), 0);
  const known = (list: RecoveryRow[]) => list.filter((r) => r.tokens !== null).length;
  const stateOf = (id: string) => batch?.rows.find((b) => b.id === id);
  return (
    <div data-testid="recovery-card" style={{ display: 'grid', gap: 8, padding: 12, border: '1px solid var(--colorNeutralStroke2)', borderRadius: 8 }}>
      <Text weight="semibold" size={500}>{rows.length} session{rows.length === 1 ? ' was' : 's were'} lost</Text>
      <Text size={200} data-testid="recovery-cause">{CAUSE_TEXT[data.cause]}{data.cause === 'reboot' && data.bootAt ? ` The server started ${new Date(data.bootAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.` : ''}</Text>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr><th style={{ textAlign: 'left' }}><span style={{ position: 'absolute', left: -9999 }}>Pick</span></th><th style={{ textAlign: 'left' }}>Session</th><th style={{ textAlign: 'left' }}>Last active</th><th style={{ textAlign: 'left' }}>What it was doing</th><th style={{ textAlign: 'left' }}>Conversation</th><th style={{ textAlign: 'left' }}>Notes</th></tr></thead>
        <tbody>
          {rows.map((r) => {
            const b = stateOf(r.id);
            return (
              <tr key={r.id} data-testid="recovery-row">
                <td><Checkbox aria-label={`Pick ${r.label}`} disabled={!can(r) || busy || !!batch?.running} checked={!!picked[r.id]} onChange={(_, d) => setPicked((p) => ({ ...p, [r.id]: !!d.checked }))} /></td>
                <td><Text weight="semibold">{r.label}</Text> <Text size={200}>{r.project}</Text></td>
                <td>{agoText(r.lastActiveAt)}</td>
                <td>{wasText(r.was)}</td>
                <td>{conversationText(r.bytes, r.tokens)}</td>
                <td>
                  {r.helper && <Badge appearance="outline" size="small">a helper Claude opened (not in Resume all)</Badge>}
                  {r.noConversation && <Badge appearance="outline" color="danger" size="small">no saved conversation</Badge>}
                  {r.account === '2' && <Badge appearance="outline" size="small">claude2</Badge>}
                  {r.folderBusy.length > 0 && <Text size={200} data-testid="recovery-busy"> {r.folderBusy.join(', ')} already running in this folder</Text>}
                  {b && <Badge appearance="filled" color={b.state === 'failed' ? 'danger' : b.state === 'started' ? 'success' : 'informative'} size="small" data-testid="recovery-state" title={b.why}>{b.state}{b.why ? `: ${b.why}` : ''}</Badge>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <Text size={200} data-testid="recovery-cost">
        {known(ticked.length ? ticked : all) === 0 ? 'The size of these conversations is unknown.' : `${ticked.length ? 'Picked' : 'Resume all'}: about ${tokensText(total(ticked.length ? ticked : all))} tokens to re-read${known(ticked.length ? ticked : all) < (ticked.length ? ticked : all).length ? ' (some sizes unknown)' : ''}.`}
        {` Your use now: ${usageLine(data.usage)}.`} {COST_NOTE}
      </Text>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <Button appearance="primary" disabled={busy || !!batch?.running || !ticked.length} data-testid="recovery-selected" onClick={() => setAsk({ rows: ticked.slice(0, MAX_RESUME), left: Math.max(0, ticked.length - MAX_RESUME) })}>Resume selected ({ticked.length > MAX_RESUME ? `first ${MAX_RESUME} of ${ticked.length}` : ticked.length})</Button>
        <Button disabled={busy || !!batch?.running || !all.length} data-testid="recovery-all" onClick={() => setAsk({ rows: all.slice(0, MAX_RESUME), left: Math.max(0, all.length - MAX_RESUME) })}>Resume all ({all.length > MAX_RESUME ? `first ${MAX_RESUME} of ${all.length}` : all.length})</Button>
        <Button disabled={!batch?.running} data-testid="recovery-stop" onClick={() => void act(() => recoveryStop())}>Stop</Button>
        <Button appearance="subtle" disabled={busy || !!batch?.running} data-testid="recovery-dismiss" onClick={() => void act(() => recoveryDismiss((ticked.length ? ticked : rows).map((r) => r.id)))}>{ticked.length ? 'Not these' : 'Not now, clear the list'}</Button>
      </div>
      {(err || error) && <Text size={200} role="alert">{err || error}</Text>}
      <Dialog open={!!ask} onOpenChange={(_, d) => { if (!d.open) setAsk(null); }}>
        <DialogSurface data-testid="recovery-confirm">
          <DialogBody>
            <DialogTitle>Resume these sessions?</DialogTitle>
            <DialogContent>
              <Text block>{ask ? willDo(ask.rows.map((r) => r.label), data.gapSeconds, ask.left) : ''}</Text>
              {ask?.rows.some((r) => r.folderBusy.length) && <Text block size={200}>Some are in a folder where another session already runs: they will share that folder.</Text>}
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setAsk(null)}>Cancel</Button>
              <Button appearance="primary" data-testid="recovery-confirm-yes" onClick={() => { const ids = (ask?.rows ?? []).map((r) => r.id); setAsk(null); setPicked({}); void act(() => recoveryResume(ids)); }}>Resume</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
