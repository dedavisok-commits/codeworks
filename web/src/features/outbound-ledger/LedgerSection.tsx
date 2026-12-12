import { useCallback, useEffect, useState } from 'react';
import { Button, Text, tokens } from '@fluentui/react-components';
import { ArrowClockwise16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';

/** One row as GET /api/outbound-ledger gives it (server/src/features/outbound-ledger/ledger.ts LedgerRow). */
export interface LedgerRow { host: string; port: number; first: number; last: number; reached: number; refused: number; failed: number; lastOutcome: 'reached' | 'refused' | 'failed' }
interface LedgerReply { rows: LedgerRow[]; total: number; source: 'browser' }

/** Words for a row's last outcome: what happened, never "safe". */
export const OUTCOME_WORDS: Record<LedgerRow['lastOutcome'], string> = {
  reached: 'reached',
  refused: 'refused by CodeWorks',
  failed: "couldn't be reached",
};

/** "host" for the usual web ports, "host:port" for any other. */
export const hostLabel = (r: Pick<LedgerRow, 'host' | 'port'>) => (r.port === 443 || r.port === 80 ? r.host : `${r.host}:${r.port}`);

const when = (ms: number) => { try { return new Date(ms).toLocaleString(); } catch { return ''; } };

/**
 * A section of the Tools & connectors window (slot tools.section): the sites the Browser window reached or was refused,
 * newest first, read only. One proxy serves the whole Browser window, so the list is the same in every session's window
 * and doesn't say which tab made the connection; a session's own commands aren't in it yet (that part waits for Walls).
 */
export default function LedgerSection(_: SlotProps['tools.section']) {
  const [state, setState] = useState<{ data: LedgerReply | null; error: string; busy: boolean }>({ data: null, error: '', busy: false });
  const [open, setOpen] = useState(false);
  const load = useCallback(async () => {
    setState((s) => ({ ...s, busy: true }));
    try {
      const data = await api<LedgerReply>('/api/outbound-ledger?limit=200');
      if (!data || !Array.isArray(data.rows)) throw new Error('The Outbound ledger answered in a form this page does not know.');
      setState({ data, error: '', busy: false });
    } catch (e) { setState((s) => ({ ...s, error: (e as Error).message, busy: false })); }
  }, []);
  useEffect(() => { if (open) void load(); }, [open, load]);
  const rows = state.data?.rows ?? [];
  return (
    <div data-testid="outbound-ledger" aria-label="Outbound ledger" style={{ display: 'grid', gap: 6, paddingTop: 8, borderTop: `1px solid ${tokens.colorNeutralStroke2}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <Button size="small" appearance="transparent" aria-expanded={open} data-testid="outbound-ledger-toggle" onClick={() => setOpen((o) => !o)}>
          <Text weight="semibold">Sites the Browser window reached</Text>
        </Button>
        <Text size={200} style={{ color: tokens.colorNeutralForeground3, marginLeft: 'auto' }}>read-only</Text>
        {open && <Button size="small" appearance="subtle" icon={<ArrowClockwise16Regular />} aria-label="Refresh the Outbound ledger" disabled={state.busy} onClick={() => void load()} />}
      </div>
      {open && (
        <>
          <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
            Every outside site CodeWorks' own browser connected to or was refused, for all projects (one browser serves them all). A record of what was reached, not a judgement: reached never means safe. A session's own commands aren't listed here yet.
          </Text>
          {state.error && <Text size={200} data-testid="outbound-ledger-error">{state.error}</Text>}
          {state.data && !rows.length && <Text size={200} data-testid="outbound-ledger-empty">Nothing yet: the Browser window hasn't opened an outside site since this was turned on.</Text>}
          {rows.length > 0 && (
            <table data-testid="outbound-ledger-table" style={{ borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ textAlign: 'left' }}><th>Site</th><th>Last</th><th>Times</th><th>Last seen</th></tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.host}:${r.port}`} data-outcome={r.lastOutcome} title={`First seen ${when(r.first)}. Reached ${r.reached}, refused ${r.refused}, couldn't be reached ${r.failed}.`}>
                    <td style={{ fontFamily: tokens.fontFamilyMonospace, paddingRight: 8 }}>{hostLabel(r)}</td>
                    <td style={{ paddingRight: 8 }}>{OUTCOME_WORDS[r.lastOutcome]}</td>
                    <td style={{ paddingRight: 8 }}>{r.reached + r.refused + r.failed}</td>
                    <td>{when(r.last)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {state.data && state.data.total > rows.length && <Text size={200}>Showing the newest {rows.length} of {state.data.total}.</Text>}
        </>
      )}
    </div>
  );
}
