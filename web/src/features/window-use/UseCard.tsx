import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Text } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { ALL_VIEWS } from '../../win/viewKinds';
import { VIEW_KINDS_AZ } from '../../win/workbook';
import { fmtTime } from '../../win/parts/askClaude';
import { useOfferedKinds } from '../../win/kindFeature';

/** One kind's line from GET /api/window-use. */
export interface KindUse { kind: string; hand: number; group: number; link: number; front: number; first: number; last: number }

/** The reply, checked: a bad or old reply shows nothing counted rather than breaking Settings. */
export function cleanUse(r: unknown): KindUse[] {
  const list = r && typeof r === 'object' ? (r as { kinds?: unknown }).kinds : undefined;
  if (!Array.isArray(list)) return [];
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0);
  return list.filter((k): k is Record<string, unknown> => !!k && typeof k === 'object' && typeof (k as { kind?: unknown }).kind === 'string')
    .map((k) => ({ kind: k.kind as string, hand: n(k.hand), group: n(k.group), link: n(k.link), front: n(k.front), first: n(k.first), last: n(k.last) }));
}

const total = (k: KindUse) => k.hand + k.group + k.link + k.front;

/**
 * Window use's card in Settings › Features (slot settings.card): each kind of window this edition has, how many times it was added
 * (by hand, as part of a group, by a link) and brought to the front, when it was last used, and the kinds never used. Says
 * what is kept and that it stays on this server, and has Reset. The off switch is the feature's own switch above this card.
 */
export default function UseCard() {
  const [rows, setRows] = useState<KindUse[] | null>(null);
  const [error, setError] = useState('');
  const [sure, setSure] = useState(false);
  const kinds = useOfferedKinds(VIEW_KINDS_AZ);
  const load = useCallback(() => { api<unknown>('/api/window-use').then((r) => { setRows(cleanUse(r)); setError(''); }).catch((e: Error) => setError(e.message || "The counts couldn't be read.")); }, []);
  useEffect(() => { load(); }, [load]);
  const by = useMemo(() => new Map((rows ?? []).map((r) => [r.kind, r])), [rows]);
  const label = (k: string) => (Object.hasOwn(ALL_VIEWS, k) ? ALL_VIEWS[k as keyof typeof ALL_VIEWS].label : k);
  const used = kinds.map((k) => by.get(k)).filter((r): r is KindUse => !!r && total(r) > 0).sort((a, b) => total(b) - total(a) || a.kind.localeCompare(b.kind));
  const never = kinds.filter((k) => !by.get(k) || total(by.get(k)!) === 0);
  const reset = async () => {
    if (!sure) { setSure(true); return; }
    setSure(false);
    try { await api('/api/window-use', { method: 'DELETE' }); load(); } catch (e) { setError((e as Error).message || "That couldn't be reset."); }
  };
  return (
    <div style={{ display: 'grid', gap: 8 }} data-testid="window-use-card">
      <Text size={200}>
        Counted on this server only, and nothing is sent anywhere. What is kept: the kind of window, how it came up (added by hand, as part
        of a group, by a link or a file asking for it, or brought to the front), how many times, and the first and last time. No project,
        session, folder or text. Bringing a window to the front is counted at most once an hour for each kind and project. This is your own use:
        use it to choose what goes in a default layout, and do not drop a window only because it shows few uses. Turn the switch above off to stop
        counting.
      </Text>
      {error && <Text role="alert" size={200} style={{ color: 'var(--error, #dc2626)' }}>{error}</Text>}
      {rows === null && !error && <Text size={200} role="status">Reading the counts…</Text>}
      {rows !== null && used.length === 0 && <Text size={200} data-testid="window-use-empty">Nothing counted yet.</Text>}
      {used.length > 0 && (
        <table data-testid="window-use-table" style={{ borderCollapse: 'collapse', fontSize: 13 }}>
          <caption style={{ textAlign: 'left', fontWeight: 600, paddingBottom: 4 }}>Windows used</caption>
          <thead><tr>{['Window', 'By hand', 'In a group', 'By a link', 'To the front', 'Last used'].map((h) => <th key={h} scope="col" style={{ textAlign: h === 'Window' ? 'left' : 'right', padding: '2px 10px 2px 0', fontWeight: 600 }}>{h}</th>)}</tr></thead>
          <tbody>
            {used.map((r) => (
              <tr key={r.kind} data-testid="window-use-row">
                <th scope="row" style={{ textAlign: 'left', fontWeight: 400, padding: '2px 10px 2px 0' }}>{label(r.kind)}</th>
                {[r.hand, r.group, r.link, r.front].map((n, i) => <td key={i} style={{ textAlign: 'right', padding: '2px 10px 2px 0' }}>{n}</td>)}
                <td style={{ textAlign: 'right', padding: '2px 0' }}>{fmtTime(r.last)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows !== null && (
        <Text size={200} data-testid="window-use-never">
          {never.length === 0 ? 'Every kind of window has been used.' : `Never used here (${never.length}): ${never.map(label).join(', ')}.`}
        </Text>
      )}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <Button size="small" onClick={() => void reset()} data-testid="window-use-reset" disabled={rows === null}>{sure ? 'Click again to reset' : 'Reset the counts'}</Button>
        {sure && <Button size="small" appearance="subtle" onClick={() => setSure(false)}>Keep them</Button>}
      </div>
    </div>
  );
}
