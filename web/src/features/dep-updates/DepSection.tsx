import { useState } from 'react';
import { Button, Field, Input, Text } from '@fluentui/react-components';
import type { SlotProps } from '../types';
import { depsApply, depsCheck, depsFinish, depsPlan, depsPlanSession, useDeps, type DepRow } from './useDeps';

/**
 * The Dependency updates section in the Up next window (slot upnext.section): one row per outdated package (name, version now,
 * newest, and whether the step is a patch, a minor or a major), a "Plan this update" button that lines up a plan-only job in THIS
 * session, "Start a planning session" (plan mode, which cannot edit files), and, once a plan is lined up, a box where the person
 * types go to line up the one update. CodeWorks never installs a package; the work is done by the session.
 */
export const STEP_WORD = { patch: 'patch step', minor: 'minor step', major: 'major step' } as const;
export const isGo = (s: string): boolean => /^go$/i.test(s.trim());
const when = (ms: number) => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function Row({ r, project, sessionId, busy, run, applying }: { r: DepRow; project: string; sessionId: string; busy: boolean; run: (fn: () => Promise<unknown>) => void; applying: string | null }) {
  const [go, setGo] = useState('');
  return (
    <div data-testid="dep-row" style={{ display: 'grid', gap: 3, borderLeft: '3px solid var(--colorNeutralStroke2, #888)', paddingLeft: 8 }}>
      <Text weight="semibold">{r.name} <Text size={200}>{r.current} to {r.latest} · {STEP_WORD[r.step]}{r.dev ? ' · dev' : ''}</Text></Text>
      {r.from === 'range' && <Text size={200}>No lock file: "now" is the lowest version its range allows.</Text>}
      {r.advisories.length > 0 && <Text size={200} data-testid="dep-advisory">The registry lists a known security advisory for the newest version ({r.advisories.join(', ')}).</Text>}
      {r.state === 'new' && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Button size="small" disabled={busy} data-testid="dep-plan" aria-label={`Plan the update of ${r.name} in this session`} onClick={() => run(() => depsPlan(project, r, sessionId))}>Plan this update</Button>
          <Button size="small" disabled={busy} data-testid="dep-plan-session" aria-label={`Start a planning session for ${r.name}`} onClick={() => run(() => depsPlanSession(project, r))}>Start a planning session</Button>
        </div>
      )}
      {r.state === 'planned' && (
        <div style={{ display: 'grid', gap: 4 }}>
          <Text size={200}>A plan was lined up. Read it in the session first. The update is a separate step, for this one package only, and only when you type go.</Text>
          <div style={{ display: 'flex', gap: 6, alignItems: 'end', flexWrap: 'wrap' }}>
            <Field label={`Type go to update ${r.name} only`}>
              <Input value={go} data-testid="dep-go" onChange={(_, x) => setGo(x.value)} />
            </Field>
            <Button size="small" appearance="primary" disabled={busy || !isGo(go) || !!applying} data-testid="dep-apply" onClick={() => run(async () => { await depsApply(project, r, sessionId, go); setGo(''); })}>Line up the update</Button>
          </div>
          {applying && <Text size={200}>{applying} is still being updated; one package at a time.</Text>}
        </div>
      )}
      {r.state === 'applying' && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <Text size={200}>The update is lined up in a session. Look at its result there, then press Finished.</Text>
          <Button size="small" disabled={busy} data-testid="dep-finish" aria-label={`Finished with ${r.name}`} onClick={() => run(() => depsFinish(project, r))}>Finished</Button>
        </div>
      )}
    </div>
  );
}

export default function DepSection({ session, project }: SlotProps['upnext.section']) {
  const { deps, error, set } = useDeps(project);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!deps) return error ? <Text size={200} role="status">Dependency updates: {error}</Text> : null;
  const run = (fn: () => Promise<unknown>) => {
    setErr(''); setBusy(true);
    void fn().then((r) => { if (r && typeof r === 'object' && 'rows' in r) set(r as never); }).catch((e) => setErr((e as Error).message)).finally(() => setBusy(false));
  };
  const applyingName = deps.applying ? deps.rows.find((r) => r.key === deps.applying)?.name ?? null : null;
  return (
    <div style={{ display: 'grid', gap: 6 }} data-testid="dep-section" role="group" aria-label="Dependency updates">
      <Text weight="semibold">Dependency updates</Text>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button size="small" disabled={busy} data-testid="dep-check" onClick={() => run(() => depsCheck(project))}>Check now</Button>
        <Text size={200} data-testid="dep-checked">{deps.checkedAt ? `Checked ${when(deps.checkedAt)}${deps.watched ? '; checked again weekly' : ''}.` : 'Not checked yet.'}</Text>
      </div>
      {error && <Text size={200} role="status" data-testid="dep-load-error">The list could not be refreshed ({error}); the rows below may be out of date.</Text>}
      {deps.checkedAt && deps.rows.length === 0 && <Text size={200}>{deps.unchecked.length ? 'Nothing that could be checked is behind.' : 'Nothing in the lists is behind.'}</Text>}
      {deps.rows.map((r) => <Row key={r.key} r={r} project={project} sessionId={session.id} busy={busy} run={run} applying={r.state === 'planned' && applyingName !== r.name ? applyingName : null} />)}
      {deps.unchecked.length > 0 && (
        <details>
          <summary><Text size={200}>{deps.unchecked.length} could not be checked (not the same as up to date)</Text></summary>
          <ul style={{ margin: 0, paddingLeft: 18 }}>{deps.unchecked.map((u) => <li key={`${u.ecosystem}:${u.name}`}><Text size={200}>{u.name}: {u.why}</Text></li>)}</ul>
        </details>
      )}
      {deps.notes.map((n) => <Text key={n} size={200}>{n}</Text>)}
      {err && <Text size={200} role="alert" data-testid="dep-error" style={{ color: 'var(--colorPaletteRedForeground1, #b10e1c)' }}>{err}</Text>}
      <Text size={100} style={{ opacity: 0.8 }}>
        Checking sends package names (not your files or paths) to the public registries and installs nothing. Jobs go to this session. Each plan and each update is a Claude turn that uses your plan's usage.
      </Text>
    </div>
  );
}
