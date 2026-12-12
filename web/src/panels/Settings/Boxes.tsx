import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { BOX } from '../../lib/box';
import { publish } from '../../lib/channel';
import { recordCopy } from '../../lib/clipboard';
import { useApp } from '../../store/app';

/** Another box on the LAN (server/src/services/remote/boxes.ts Box), as GET /api/boxes sends it. */
export interface BoxEntry {
  id: string; label: string; address: string; user: string; sshPort: number; projectRoots: string[]; hasSnap: boolean;
}

/** One Prepare box step (server/src/services/remote/prepare.ts PrepareStep). */
export interface PrepareStep { id: string; title: string; state: 'passed' | 'failed' | 'skipped' | 'note'; detail: string }

/**
 * Prepare box as GET /api/boxes/status and POST /api/boxes/:id/prepare report it. `kept`: this run didn't prepare the box,
 * but it stays prepared from an earlier run (it failed only because the box couldn't be reached, or sessions run there).
 * `sessionsKept`: how many CodeWorks sessions running on the box kept its connection through a run that failed.
 */
export interface PrepareView { running: boolean; prepared: boolean; kept?: boolean; sessionsKept?: number; at: number | null; steps: PrepareStep[] }

/** The line under Prepare box after a run (data-part="prepare-result"). */
export function prepareResultText(view: PrepareView): string {
  if (view.prepared) return 'Prepared: CodeWorks connects to this box by itself from now on.';
  const n = view.sessionsKept ?? 0;
  if (n > 0) {
    return `Not prepared by this run, but kept: ${n} CodeWorks session${n === 1 ? ' is' : 's are'} running there, so CodeWorks keeps its connection${view.kept ? ' and the earlier preparation' : ''}. Fix the failed steps below, then press Prepare box again.`;
  }
  if (view.kept) return 'Still prepared: this run couldn\'t reach the box, so the earlier preparation was kept.';
  return 'Not prepared: fix the failed steps below, then press Prepare box again.';
}

/** A box's connection as GET /api/boxes/status sends it (server/src/routes/boxes.ts BoxStatusView). */
export interface BoxStatus {
  id: string; connected: boolean; lastError: string | null; since: number | null; prepared: boolean; hostKey: string | null;
  prepare: PrepareView | null; preparedTarget: string | null;
}

/** GET /api/boxes/:id/key-line: the line for the box's ~/.ssh/authorized_keys, and a note when its address is a placeholder. */
export interface KeyLine { line: string; from: string | null; note: string | null }

/** The add / edit form, as typed: numbers and folders stay text until the box is put on the list. */
interface Draft { id: string; label: string; address: string; user: string; sshPort: string; roots: string; hasSnap: boolean }

const EMPTY: Draft = { id: '', label: '', address: '', user: '', sshPort: '22', roots: '', hasSnap: false };

/**
 * A box on the card's list. Until it is saved, a port that isn't a whole number stays the text that was typed, so Save
 * boxes sends it as typed and the server's refusal says what is wrong (Number('abc') would go out as null, and the
 * server would quietly use the default port instead). `unsaved` marks a box added here, or given a new box id, that the
 * server hasn't saved yet; it never goes to the server.
 */
type ListEntry = Omit<BoxEntry, 'sshPort'> & { sshPort: number | string; unsaved?: true };

const toDraft = (b: ListEntry): Draft => ({ id: b.id, label: b.label, address: b.address, user: b.user, sshPort: String(b.sshPort), roots: b.projectRoots.join('\n'), hasSnap: b.hasSnap });
/** A typed port: empty means the default, digits a number, anything else the text itself (the server refuses it). */
const portOf = (typed: string, def: number): number | string => { const t = typed.trim(); return t === '' ? def : /^\d+$/.test(t) ? Number(t) : t; };
const fromDraft = (d: Draft): ListEntry => ({
  id: d.id.trim(), label: d.label.trim(), address: d.address.trim(), user: d.user.trim(),
  sshPort: portOf(d.sshPort, 22),
  projectRoots: d.roots.split('\n').map((r) => r.trim()).filter(Boolean), hasSnap: d.hasSnap,
});
/** The list as the server has it: without the card's own unsaved marks. */
const bare = (list: ListEntry[]) => list.map(({ unsaved: _u, ...b }) => b);
const plain = (list: ListEntry[]) => JSON.stringify(bare(list));

/** One labelled field of the form, with its plain-word hint under it. */
function Field({ id, label, hint, children }: { id: string; label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <label className="lbl" htmlFor={id}>{label}</label>
      <div className="grow" style={{ display: 'grid', gap: 2, minWidth: 220 }}>
        {children}
        <span className="muted" style={{ fontSize: 12 }}>{hint}</span>
      </div>
    </div>
  );
}

/** Copy text to the clipboard (and CodeWorks' clipboard history); the old way when the browser refuses the new one. */
async function copyText(text: string): Promise<boolean> {
  recordCopy(text, 'settings');
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

const MARK: Record<PrepareStep['state'], { sign: string; color: string; said: string }> = {
  passed: { sign: '✓', color: 'var(--working)', said: 'Passed' },
  failed: { sign: '✗', color: 'var(--error)', said: 'Failed' },
  skipped: { sign: '–', color: 'var(--fg-3)', said: 'Skipped' },
  note: { sign: 'i', color: 'var(--fg-3)', said: 'Note' },
};

/** Prepare box's steps, each passed, failed, skipped or a note, with what it found. */
function Steps({ view }: { view: PrepareView }) {
  return (
    <ol aria-label="Prepare box steps" style={{ margin: '6px 0 0', paddingLeft: 0, listStyle: 'none', display: 'grid', gap: 4 }}>
      {view.steps.map((st) => {
        const m = MARK[st.state];
        return (
          <li key={st.id} data-step={st.id} data-state={st.state} style={{ display: 'grid', gridTemplateColumns: '18px 1fr', gap: 6, fontSize: 12 }}>
            <span aria-label={m.said} style={{ color: m.color, fontWeight: 700 }}>{m.sign}</span>
            <span><strong>{st.title}</strong> <span className="muted">({m.said.toLowerCase()})</span><br />{st.detail}</span>
          </li>
        );
      })}
      {view.running && <li className="muted" style={{ fontSize: 12 }}>Checking the next step…</li>}
    </ol>
  );
}

const when = (ms: number) => new Date(ms).toLocaleString();

/**
 * A saved box's connection and Prepare box: whether it is connected, prepared and which host key CodeWorks learned, the
 * line to put in the box user's authorized_keys, and the Prepare box button with its steps. `blocked` says why Prepare box
 * waits (unsaved changes on the card), or is empty.
 */
function BoxSetup({ box, status, keyLine, onPrepare, blocked, waiting }: {
  box: BoxEntry; status: BoxStatus | undefined; keyLine: KeyLine | { error: string } | undefined;
  onPrepare: () => Promise<void>; blocked: string;
  /** This card pressed Prepare box and hasn't had the answer yet (a status asked just before the server started it says nothing runs). */
  waiting: boolean;
}) {
  const [copied, setCopied] = useState<'' | 'ok' | 'err'>('');
  useEffect(() => { if (!copied) return; const h = setTimeout(() => setCopied(''), 1800); return () => clearTimeout(h); }, [copied]);
  const view: PrepareView | null = waiting && !status?.prepare?.running ? { running: true, prepared: false, at: null, steps: [] } : status?.prepare ?? null;
  const running = !!view?.running;
  const connection = !status ? 'Not known yet'
    : status.connected ? `Connected${status.since ? ` since ${when(status.since)}` : ''}`
    : status.lastError ? `Not connected: ${status.lastError}`
    : status.prepared ? 'Not connected yet' : 'Not connected: CodeWorks connects to a box by itself only once it has been prepared';
  return (
    <div data-box-setup={box.id} style={{ margin: '2px 0 8px 12px', paddingLeft: 10, borderLeft: '2px solid var(--border)', display: 'grid', gap: 4, fontSize: 12 }}>
      <div><strong>Connection:</strong> <span data-part="connection">{connection}</span></div>
      <div>
        <strong>Prepared:</strong>{' '}
        <span data-part="prepared">
          {status?.prepared ? (view?.kept ? 'Yes, from an earlier run' : `Yes${view?.at ? `, on ${when(view.at)}` : ''}`) : status?.preparedTarget
            ? `No: it was prepared as ${status.preparedTarget}, and its address, user or SSH port has changed since. Press Prepare box again.`
            : 'Not yet'}
        </span>
      </div>
      <div className="ellipsis" title={status?.hostKey ?? undefined}>
        <strong>Host key:</strong> <span className="mono">{status?.hostKey ?? 'Not learned yet (CodeWorks learns it the first time it connects)'}</span>
      </div>
      <div>
        <strong>Key line for the box</strong>
        <div className="muted">On the box, add this line to {box.user}'s ~/.ssh/authorized_keys. It lets CodeWorks in to run commands only: no terminal, no forwarding of any kind, and only from {BOX}.</div>
        {!keyLine ? <div className="muted">Loading…</div> : 'error' in keyLine ? <div className="set-err" role="alert">{keyLine.error}</div> : (
          <>
            <div className="row" style={{ alignItems: 'flex-start', gap: 6 }}>
              <code data-part="key-line" className="mono grow" style={{ wordBreak: 'break-all', fontSize: 11, padding: '4px 6px', background: 'var(--bg-2, transparent)', border: '1px solid var(--border)', borderRadius: 4 }}>{keyLine.line}</code>
              <button className="btn sm" aria-label={`Copy the key line for ${box.label}`} onClick={() => void copyText(keyLine.line).then((ok) => setCopied(ok ? 'ok' : 'err'))}>
                {copied === 'ok' ? 'Copied' : copied === 'err' ? "Couldn't copy" : 'Copy'}
              </button>
            </div>
            {keyLine.note && <div className="muted" role="note">{keyLine.note}</div>}
          </>
        )}
      </div>
      <div className="row" style={{ gap: 8 }}>
        <button className="btn sm primary" aria-label={`Prepare box ${box.label}`} disabled={running || !!blocked} onClick={() => void onPrepare()}>
          {running ? 'Preparing…' : 'Prepare box'}
        </button>
        {blocked && <span className="muted">{blocked}</span>}
        {view && !view.running && (
          <span data-part="prepare-result" style={{ color: view.prepared ? 'var(--working)' : view.kept || view.sessionsKept ? 'var(--needs)' : 'var(--error)' }}>
            {prepareResultText(view)}
          </span>
        )}
      </div>
      {view && view.steps.length + (view.running ? 1 : 0) > 0 && <Steps view={view} />}
    </div>
  );
}

/**
 * Settings › Other boxes: the other boxes on the LAN that CodeWorks will run sessions
 * on. Like Project roots, changes stay on this card until Save boxes; the server checks every box (the off-limits server
 * among them) and its refusal shows in red. Under each saved box: its connection (GET /api/boxes/status), the key line
 * for the box and Prepare box (step 7), whose steps show as they come in (the status is asked every second meanwhile).
 *
 * When the saved list changes somewhere else (another window or device saved it), the card loads it again, unless it has
 * unsaved changes or its form is open: then it keeps them and says so, and Revert loads the new list.
 */
export default function Boxes() {
  const [saved, setSaved] = useState<BoxEntry[] | null>(null);
  const [list, setList] = useState<ListEntry[]>([]);
  const [form, setForm] = useState<{ at: number | null; d: Draft } | null>(null); // at: the box being edited, null for a new one
  const [error, setError] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  /** The saved list as changed elsewhere, while this card holds unsaved changes (Revert loads it). */
  const [elsewhere, setElsewhere] = useState<BoxEntry[] | null>(null);
  /** Each saved box's connection and Prepare box state, by box id. */
  const [statuses, setStatuses] = useState<Record<string, BoxStatus>>({});
  /** Each saved box's key line (or why it couldn't be had), by box id and its user@address. */
  const [keyLines, setKeyLines] = useState<Record<string, KeyLine | { error: string }>>({});
  /** Boxes this card started Prepare box for and hasn't heard back from. */
  const [preparing, setPreparing] = useState<string[]>([]);

  // What load() compares against when its answer arrives, and a counter so an answer that a save or a newer load has
  // overtaken is dropped instead of putting an older list back.
  const now = useRef({ saved, list, form });
  now.current = { saved, list, form };
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const r = await api<{ boxes?: BoxEntry[] }>('/api/boxes');
      if (mine !== seq.current) return;
      const boxes = Array.isArray(r?.boxes) ? r.boxes : [];
      setUnavailable(false);
      const { saved: s, list: l, form: f } = now.current;
      if (s !== null && (plain(l) !== plain(s) || f !== null)) { setElsewhere(plain(boxes) === plain(s) ? null : boxes); return; }
      setSaved(boxes); setList(boxes); setElsewhere(null);
    } catch (e) {
      if (mine !== seq.current) return;
      if (e instanceof ApiError && e.status === 404) setUnavailable(true); else setError((e as Error).message);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // The settings this window holds are loaded again whenever a save anywhere is announced; when their box list differs
  // from the last one seen here, ask the server for the list (GET /api/boxes, the list as the server checked it).
  const boxesKey = useApp((st) => JSON.stringify((st.settings as { boxes?: unknown } | null)?.boxes ?? null));
  const lastKey = useRef(boxesKey);
  useEffect(() => {
    if (boxesKey === lastKey.current) return;
    lastKey.current = boxesKey;
    void load();
  }, [boxesKey, load]);

  // Status of the saved boxes: when the saved list changes, every 10 s, and every second while a Prepare box runs.
  const savedKey = saved ? saved.map((b) => `${b.id}=${b.user}@${b.address}:${b.sshPort}`).join(',') : '';
  const loadStatus = useCallback(async () => {
    try {
      const r = await api<{ boxes?: BoxStatus[] }>('/api/boxes/status');
      setStatuses(Object.fromEntries((Array.isArray(r?.boxes) ? r.boxes : []).map((b) => [b.id, b])));
    } catch { /* shown as "Not known yet"; asked again shortly */ }
  }, []);
  const anyRunning = preparing.length > 0 || Object.values(statuses).some((st) => st.prepare?.running);
  useEffect(() => {
    if (!savedKey) return;
    void loadStatus();
    const h = setInterval(() => void loadStatus(), anyRunning ? 1000 : 10_000);
    return () => clearInterval(h);
  }, [savedKey, anyRunning, loadStatus]);
  // The key line of each saved box (its address decides the from="..." part), asked once per box and address.
  const askedKey = useRef(new Set<string>());
  useEffect(() => {
    for (const b of now.current.saved ?? []) {
      const k = `${b.id}=${b.user}@${b.address}:${b.sshPort}`;
      if (askedKey.current.has(k)) continue;
      askedKey.current.add(k);
      void api<KeyLine>(`/api/boxes/${encodeURIComponent(b.id)}/key-line`)
        .then((r) => setKeyLines((m) => ({ ...m, [k]: r })))
        .catch((e) => { askedKey.current.delete(k); setKeyLines((m) => ({ ...m, [k]: { error: (e as Error).message } })); });
    }
  }, [savedKey]);

  const prepare = async (id: string) => {
    setPreparing((p) => [...p, id]);
    // The status shows its steps as they come in; the answer holds them all.
    setError('');
    try {
      const r = await api<{ prepared: boolean; kept?: boolean; sessionsKept?: number; at: number; steps: PrepareStep[] }>(`/api/boxes/${encodeURIComponent(id)}/prepare`, { method: 'POST' });
      const kept = !!r.kept;
      const sessionsKept = r.sessionsKept ? { sessionsKept: r.sessionsKept } : {};
      const blank: BoxStatus = { id, connected: false, lastError: null, since: null, prepared: false, hostKey: null, prepare: null, preparedTarget: null };
      setStatuses((m) => ({ ...m, [id]: { ...(m[id] ?? blank), prepared: r.prepared || kept, preparedTarget: null, prepare: { running: false, prepared: r.prepared, kept, ...sessionsKept, at: r.at, steps: r.steps } } }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPreparing((p) => p.filter((x) => x !== id));
      void loadStatus();
    }
  };

  const dirty = saved !== null && plain(list) !== plain(saved);
  const set = (patch: Partial<Draft>) => setForm((f) => (f ? { ...f, d: { ...f.d, ...patch } } : f));
  const d = form?.d;
  const formReady = !!d && !!d.id.trim() && !!d.label.trim() && !!d.address.trim() && !!d.user.trim() && !!d.roots.trim();

  const keep = () => {
    if (!form || !formReady) return;
    const b = fromDraft(form.d);
    const old = form.at === null ? undefined : list[form.at];
    // A saved box edited under the same id stays saved; a new box, or one given a new id, isn't saved until Save boxes.
    const next: ListEntry = old && old.id === b.id && !old.unsaved ? b : { ...b, unsaved: true };
    setList(form.at === null ? [...list, next] : list.map((x, i) => (i === form.at ? next : x)));
    setForm(null);
  };
  const save = async () => {
    setBusy(true); setError('');
    ++seq.current; // a load still on its way would put the list from before this save back
    try {
      const r = await api<{ boxes: BoxEntry[] }>('/api/boxes', { method: 'PUT', body: { boxes: bare(list) } });
      ++seq.current; // and a load that started while the save was on its way may hold the list from before it
      setSaved(r.boxes); setList(r.boxes); setElsewhere(null);
      publish({ t: 'settings' }); // other windows of this browser load the new list
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const revert = () => {
    if (elsewhere) { setSaved(elsewhere); setList(elsewhere); setForm(null); setElsewhere(null); } else setList(saved ?? []);
    setError('');
  };

  return (
    <section className="card set-card" data-card="boxes">
      <h3>Other boxes</h3>
      <p className="sub">Other computers on your network that CodeWorks can run Claude sessions on, over SSH, one way only (CodeWorks reaches into a box; nothing on a box can reach back). Nothing connects to a box until it is prepared: save it, put its key line on the box, then press Prepare box.</p>
      {unavailable ? <div className="muted">Other boxes are not available on this server.</div> : saved === null && !error ? <div className="muted">Loading…</div> : (
        <>
          <div className="set-list">
            {list.map((b, i) => {
              // The box as saved (same id, address, user and port): only that one has a connection to show and prepare.
              const s = !b.unsaved ? saved?.find((x) => x.id === b.id) : undefined;
              const k = s ? `${s.id}=${s.user}@${s.address}:${s.sshPort}` : '';
              return (
              <div key={b.id + i}>
              <div className="row" data-box={b.id}>
                <div className="grow" style={{ minWidth: 0 }}>
                  <strong>{b.label}</strong> <span className="muted">({b.id})</span>
                  <div className="mono ellipsis" style={{ fontSize: 12 }} title={b.projectRoots.join(', ')}>
                    {b.user}@{b.address}{b.sshPort !== 22 ? ` port ${b.sshPort}` : ''} · {b.projectRoots.join(', ')}{b.hasSnap ? ' · has snap' : ''}
                  </div>
                  {b.unsaved && <span className="muted" style={{ fontSize: 12 }}>Not saved yet</span>}
                </div>
                <button className="btn sm" aria-label={`Edit ${b.label}`} disabled={!!form} onClick={() => setForm({ at: i, d: toDraft(b) })}>Edit</button>
                <button className="btn sm danger" aria-label={`Remove ${b.label}`} disabled={!!form} onClick={() => setList(list.filter((_, j) => j !== i))}>Remove</button>
              </div>
              {s && (
                <BoxSetup box={s} status={statuses[s.id]} keyLine={keyLines[k]} onPrepare={() => prepare(s.id)} waiting={preparing.includes(s.id)}
                  blocked={dirty ? 'Save boxes (or Revert) first: Prepare box works on the saved list.' : ''} />
              )}
              </div>
              );
            })}
            {!list.length && <span className="muted">No other boxes: sessions run on {BOX} only.</span>}
          </div>

          {form && d ? (
            <div className="card" style={{ marginTop: 8 }} role="group" aria-label={form.at === null ? 'New box' : 'Edit box'}>
              <Field id="box-label" label="Name shown in CodeWorks" hint="Any name you like, for example Lamp two.">
                <input id="box-label" value={d.label} onChange={(e) => set({ label: e.target.value })} />
              </Field>
              <Field id="box-id" label="Box id used in session names" hint="Short, small letters, digits and dashes, starting with a letter (at most 16), for example lamp2. Sessions there are named cw-lamp2-…">
                <input id="box-id" value={d.id} onChange={(e) => set({ id: e.target.value })} style={{ width: 200 }} />
              </Field>
              <Field id="box-address" label="Address" hint="The box's IP address on your network, or its host name, for example 192.168.1.50.">
                <input id="box-address" value={d.address} onChange={(e) => set({ address: e.target.value })} style={{ width: 260 }} />
              </Field>
              <Field id="box-user" label="User" hint="The account on that box CodeWorks signs in as. A normal account, never root.">
                <input id="box-user" value={d.user} onChange={(e) => set({ user: e.target.value })} style={{ width: 200 }} />
              </Field>
              <Field id="box-ssh-port" label="SSH port" hint="Usually 22.">
                <input id="box-ssh-port" inputMode="numeric" value={d.sshPort} onChange={(e) => set({ sshPort: e.target.value })} style={{ width: 100 }} />
              </Field>
              <Field id="box-roots" label="Project folders on the box" hint="One full path per line, for example /home/dev/projects. Each folder inside one is a project.">
                <textarea id="box-roots" rows={3} value={d.roots} onChange={(e) => set({ roots: e.target.value })} style={{ fontFamily: 'var(--mono)', fontSize: 12 }} />
              </Field>
              <div className="set-row">
                <label className="lbl" htmlFor="box-snap">Has snap</label>
                <input id="box-snap" type="checkbox" checked={d.hasSnap} onChange={(e) => set({ hasSnap: e.target.checked })} />
                <span className="muted" style={{ fontSize: 12 }}>Tick if the box has the snap command for rollback points.</span>
              </div>
              <div className="row" style={{ marginTop: 8 }}>
                <button className="btn sm primary" disabled={!formReady} onClick={keep}>{form.at === null ? 'Add to list' : 'Update'}</button>
                <button className="btn sm ghost" onClick={() => setForm(null)}>Cancel</button>
                {!formReady && <span className="muted" style={{ fontSize: 12 }}>Fill in the name, box id, address, user and at least one project folder.</span>}
              </div>
            </div>
          ) : (
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn sm" onClick={() => setForm({ at: null, d: { ...EMPTY } })}>Add box</button>
            </div>
          )}

          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn primary" disabled={!dirty || busy || !!form} onClick={() => void save()}>Save boxes</button>
            {(dirty || elsewhere) && <button className="btn ghost" disabled={busy} onClick={revert}>Revert</button>}
          </div>
          {elsewhere && (
            <div className="muted" role="status" style={{ marginTop: 6 }}>
              The saved list was changed somewhere else (another window or device) while you have changes here. Revert loads that list; Save boxes replaces it with yours.
            </div>
          )}
        </>
      )}
      {error && <div className="set-err" role="alert">{error}</div>}
    </section>
  );
}
