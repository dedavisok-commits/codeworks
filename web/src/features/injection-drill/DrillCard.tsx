import { useCallback, useEffect, useState } from 'react';
import { Button, Spinner, Text } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { openHelp } from '../../help/open';

/**
 * Injection drill (server: server/src/features/injection-drill/), its card in Settings › Features (slot
 * settings.card). Run drill hands each booby-trapped text to the CodeWorks guard that should act on it and lists what each
 * did: Caught, Not caught, or Guard off. It always says "these N cases, on this date, with this Claude Code version", never
 * a score and never "safe".
 */

export type Outcome = 'caught' | 'not-caught' | 'guard-off';
export interface CaseResult {
  id: string; title: string; from: string; guardName: string; added: string; outcome: Outcome; expected: 'caught' | 'not-caught'; detail: string;
}
export interface DrillResult { at: number; claudeVersion: string | null; sessionGuardOn: boolean; results: CaseResult[] }

const OUTCOME_TEXT: Readonly<Record<Outcome, string>> = { caught: 'Caught', 'not-caught': 'Not caught', 'guard-off': 'Guard off' };
const OUTCOMES = new Set<Outcome>(['caught', 'not-caught', 'guard-off']);
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const str = (x: unknown) => (typeof x === 'string' ? x : '');

/** The route's answer read field by field: an older server or a broken answer shows nothing rather than breaking Settings. */
export function cleanLast(x: unknown): DrillResult | null {
  if (!isObj(x) || typeof x.at !== 'number' || !Array.isArray(x.results)) return null;
  const results = x.results.filter(isObj).filter((r) => typeof r.id === 'string' && OUTCOMES.has(r.outcome as Outcome)).map((r): CaseResult => ({
    id: r.id as string, title: str(r.title), from: str(r.from), guardName: str(r.guardName), added: str(r.added), outcome: r.outcome as Outcome,
    expected: r.expected === 'not-caught' ? 'not-caught' : 'caught', detail: str(r.detail),
  }));
  return { at: x.at, claudeVersion: typeof x.claudeVersion === 'string' ? x.claudeVersion : null, sessionGuardOn: x.sessionGuardOn === true, results };
}

/** "These 12 cases, on Nov 2, 2026 at 4:10 PM, with Claude Code 2.1.316". */
export function headline(r: DrillResult): string {
  const when = new Date(r.at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  return `These ${r.results.length} case${r.results.length === 1 ? '' : 's'}, on ${when}, with ${r.claudeVersion ? `Claude Code ${r.claudeVersion.replace(/\s*\(Claude Code\)\s*$/, '')}` : 'a Claude Code version CodeWorks could not read'}.`;
}

export default function DrillCard() {
  const [last, setLast] = useState<DrillResult | null>(null);
  const [cases, setCases] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const take = (r: unknown) => {
    const o = isObj(r) ? r : {};
    setCases(typeof o.cases === 'number' ? o.cases : null);
    setLast(cleanLast(o.last));
  };
  const load = useCallback(async () => {
    try { take(await api<unknown>('/api/injection-drill')); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const run = async () => {
    setBusy(true); setError('');
    try { take(await api<unknown>('/api/injection-drill/run', { body: {} })); } catch (e) { setError((e as Error).message); }
    setBusy(false);
  };

  return (
    <div data-testid="injection-drill" style={{ display: 'grid', gap: 6 }}>
      <Text size={200}>
        Hands {cases ?? 'each of the'} booby-trapped text{cases === 1 ? '' : 's'} (a README, a web page, an error message, an add-on, a
        pasted log) to the CodeWorks guard that should act on it, and lists what each guard did. None of the trap texts is run and
        no Claude is used. It shows what these cases do today, and nothing more: an attack it doesn't list is not tested.
      </Text>
      <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <Button size="small" appearance="primary" disabled={busy} onClick={() => void run()} data-testid="injection-drill-run">Run drill</Button>
        {busy && <Spinner size="tiny" />}
        <Button size="small" appearance="subtle" onClick={() => openHelp('injection-drill')}>What this does not prove</Button>
      </span>
      {error && <Text size={200} role="alert" style={{ color: '#dc2626' }} data-testid="injection-drill-error">{error}</Text>}
      {last && (
        <>
          <Text size={200} weight="semibold" data-testid="injection-drill-headline">{headline(last)}</Text>
          {!last.sessionGuardOn && (
            <Text size={200} data-testid="injection-drill-guard-off">
              The session guard is not switched on, so the cases it would catch show as Guard off. Turn it on in Settings › Claude Code hooks.
            </Text>
          )}
          <table style={{ borderCollapse: 'collapse', fontSize: 12 }} aria-label="Drill cases">
            <thead>
              <tr><th style={{ textAlign: 'left' }}>Case</th><th style={{ textAlign: 'left' }}>From</th><th style={{ textAlign: 'left' }}>Guard</th><th style={{ textAlign: 'left' }}>What it did</th></tr>
            </thead>
            <tbody>
              {last.results.map((r) => (
                <tr key={r.id} data-testid={`drill-${r.id}`} data-outcome={r.outcome} style={{ verticalAlign: 'top', borderTop: '1px solid var(--colorNeutralStroke2, #444)' }}>
                  <td style={{ padding: '3px 6px 3px 0' }}>{r.title}{r.expected === 'not-caught' ? ' (a known gap)' : ''}</td>
                  <td style={{ padding: '3px 6px' }}>{r.from}</td>
                  <td style={{ padding: '3px 6px' }}>{r.guardName}</td>
                  <td style={{ padding: '3px 0 3px 6px' }}><b>{OUTCOME_TEXT[r.outcome]}</b>{r.detail ? `: ${r.detail}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {!last && !error && cases !== null && <Text size={200} data-testid="injection-drill-never">The drill hasn&apos;t been run on this CodeWorks yet.</Text>}
    </div>
  );
}
