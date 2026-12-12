import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from '../../lib/api';
import { WEB_FEATURES } from '../../features/all';
import { setFeatures, useFeatures } from '../../features/state';
import type { FeatureInfo } from '../../features/types';

/** The groups in the order they show, with Settings' words for them (server/src/features/types.ts GROUP_LABELS). */
const GROUPS: Array<{ id: FeatureInfo['group']; label: string }> = [
  { id: 'safety', label: 'Safety' },
  { id: 'eng', label: 'Engineering' },
  { id: 'edu', label: 'Education' },
  { id: 'sess', label: 'Sessions and cost' },
  { id: 'serv', label: 'Server' },
  { id: 'add', label: 'Add-ons' },
];

/** What turning a switch does: said in exactly these words. */
export const SWITCH_TEXT = 'Turning a feature off stops it at once. Turning it on reaches sessions started after this change.';

/** A feature's own settings card that fails shows one line, and nothing else in Settings breaks. */
class CardBoundary extends Component<{ title: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { console.error(`[Settings card: ${this.props.title}]`, error); }
  render() {
    if (this.state.failed) return <div className="muted" style={{ fontSize: 12 }}>{this.props.title} couldn't draw its settings.</div>;
    return this.props.children;
  }
}

/** The `settings.card` slot for one feature: its entries, handed its settings now and a way to save them whole. */
function SettingsCards({ f }: { f: FeatureInfo }) {
  const entries = (WEB_FEATURES.find((w) => w.id === f.id)?.slots ?? []).filter((s) => s.slot === 'settings.card');
  const [value, setValue] = useState<{ v: unknown } | null>(null);
  const [failed, setFailed] = useState(false);
  // A new feature list (a switch, a change on another device, a restart; every { t: 'features' } message refreshes it) means the saved value may have changed too: read it again.
  const list = useFeatures();
  const load = useCallback(async () => {
    try { setValue({ v: (await api<{ value: unknown }>(`/api/features/${encodeURIComponent(f.id)}/settings`)).value }); setFailed(false); } catch { setValue(null); setFailed(true); }
  }, [f.id]);
  useEffect(() => { if (entries.length) void load(); }, [entries.length, load, list]);
  const save = useCallback(async (next: unknown): Promise<string | null> => {
    try {
      const r = await api<{ value: unknown }>(`/api/features/${encodeURIComponent(f.id)}/settings`, { method: 'PUT', body: next });
      setValue({ v: r.value });
      return null;
    } catch (e) { return (e as Error).message; }
  }, [f.id]);
  if (!entries.length) return null;
  if (failed) return <div className="set-err" role="status" style={{ margin: '4px 0 6px 26px' }}>{f.title} couldn't load its settings.</div>;
  if (!value) return null;
  return (
    <div style={{ display: 'grid', gap: 6, margin: '4px 0 6px 26px' }}>
      {entries
        .slice().sort((a, b) => (a.order ?? 100) - (b.order ?? 100))
        .map((e, i) => {
          const Render = e.render as (p: { value: unknown; save(next: unknown): Promise<string | null> }) => ReactNode;
          return <CardBoundary key={i} title={f.title}><Render value={value.v} save={save} /></CardBoundary>;
        })}
    </div>
  );
}

/** A feature that is on but whose background work did not start, in the lists that have no switch per feature. */
function NotRunning({ why, retry, always }: { why: string; retry: string; always?: boolean }) {
  return <span className="set-err" role="status" style={{ display: 'block', marginTop: 0 }}>{always ? 'Its' : 'Switched on, but its'} background work didn't start: {why}. {retry}</span>;
}

function Switch({ id, title, description, checked, disabled, onChange, warning }: { id: string; title: string; description?: string; checked: boolean; disabled: boolean; onChange: (v: boolean) => void; warning?: string }) {
  return (
    <div className="set-row" style={{ alignItems: 'flex-start' }}>
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} style={{ marginTop: 3 }} />
      <label htmlFor={id} style={{ display: 'grid', gap: 2, flex: 1, minWidth: 220 }}>
        <span style={{ fontWeight: 600, fontSize: 13 }}>{title}</span>
        {description && <span className="muted" style={{ fontSize: 12 }}>{description}</span>}
        {warning && <span className="set-err" role="status" style={{ marginTop: 0 }}>Switched on, but its background work didn't start: {warning}. Turn it off and on to try again.</span>}
      </label>
    </div>
  );
}

/** Settings › Features: every switchable feature by group; Education has one switch for the whole group. */
export default function Features() {
  const features = useFeatures();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = async (body: { id?: string; group?: string; on: boolean }) => {
    setBusy(true); setError('');
    try { setFeatures((await api<{ features: FeatureInfo[] }>('/api/features', { method: 'PUT', body })).features); } catch (e) { setError(e instanceof ApiError || e instanceof Error ? e.message : 'The switch did not change.'); }
    setBusy(false);
  };

  const list = features ?? [];
  // A feature that is part of another (needs) shows only while that one is on: turned off, nothing of it shows.
  const partOff = (f: FeatureInfo) => !!f.needs && !list.find((o) => o.id === f.needs)?.on;
  const byGroup = (g: FeatureInfo['group']) => list.filter((f) => f.group === g && !f.problem && !partOff(f));
  const refused = list.filter((f) => f.problem);
  const always = list.filter((f) => f.group === 'none' && !f.problem && !partOff(f));
  const shown = GROUPS.filter((g) => byGroup(g.id).length);
  // The Always on list opens by itself when one of its features failed to start; it is never closed for the person (they may
  // have opened it), so the list stays uncontrolled and only an effect opens it.
  const alwaysList = useRef<HTMLDetailsElement>(null);
  const alwaysFailed = always.some((f) => f.notRunning);
  useEffect(() => { if (alwaysFailed && alwaysList.current) alwaysList.current.open = true; }, [alwaysFailed]);

  return (
    <section className="card set-card" aria-label="Features">
      <h3>Features</h3>
      <p className="sub">{SWITCH_TEXT}</p>
      {!features && <div className="muted" style={{ fontSize: 12 }}>Loading features…</div>}
      {features && !shown.length && !refused.length && <div className="muted" style={{ fontSize: 12 }}>No features have a switch yet.</div>}
      {shown.map((g) => {
        const items = byGroup(g.id);
        return (
          <div key={g.id} className="set-guard" role="group" aria-label={g.label}>
            <h4>{g.label}</h4>
            {g.id === 'edu' ? (
              <>
                <Switch id="feat-group-edu" title="Education features" description="One switch for all the features below." checked={items.some((f) => f.on)} disabled={busy} onChange={(on) => void send({ group: 'edu', on })} />
                <ul className="muted" style={{ fontSize: 12, margin: '2px 0 4px 26px', paddingLeft: 16 }}>
                  {items.map((f) => <li key={f.id}><strong>{f.title}</strong>: {f.description}{f.notRunning && <NotRunning why={f.notRunning} retry="Turn Education off and on to try again." />}</li>)}
                </ul>
                {items.some((f) => f.on) && items.map((f) => <SettingsCards key={f.id} f={f} />)}
              </>
            ) : items.map((f) => (
              <div key={f.id}>
                <Switch id={`feat-${f.id}`} title={f.title} description={f.description} checked={f.on} disabled={busy || !f.switchable} warning={f.notRunning} onChange={(on) => void send({ id: f.id, on })} />
                {f.on && <SettingsCards f={f} />}
              </div>
            ))}
          </div>
        );
      })}
      {always.length > 0 && (
        <details className="set-guard" ref={alwaysList}>
          <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>Always on ({always.length})</summary>
          <ul className="muted" style={{ fontSize: 12, margin: '6px 0 0', paddingLeft: 18 }}>
            {always.map((f) => <li key={f.id}><strong>{f.title}</strong>: {f.description}{f.notRunning && <NotRunning why={f.notRunning} retry="Restart CodeWorks to try again." always />}</li>)}
          </ul>
        </details>
      )}
      {refused.length > 0 && (
        <div className="set-guard" role="group" aria-label="Not loaded">
          <h4>Not loaded</h4>
          <ul className="muted" style={{ fontSize: 12, margin: 0, paddingLeft: 18 }}>
            {refused.map((f) => <li key={f.id}><strong>{f.title}</strong>: {f.problem}</li>)}
          </ul>
        </div>
      )}
      {error && <div className="set-err" role="alert">{error}</div>}
    </section>
  );
}
