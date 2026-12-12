import Logo, { logoVariant, type LogoVariant } from '../../win/parts/Logo';
import { VERSION } from '../../win/Shell';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { publish } from '../../lib/channel';
import { useApp } from '../../store/app';
import type { HearingState, Settings } from '../../lib/types';
import { clock, isHearing, keyWords } from '../../win/parts/hearing';
import Accessibility from './Accessibility';
import Boxes from './Boxes';
import { useFeatureOn } from '../../features/state';
import { IS_CLEAN, PROFILE } from '../../profile';
import { BOX } from '../../lib/box';
import ClaudeAccounts from './ClaudeAccounts';
import ClaudeSignIn from './ClaudeSignIn';
import ConsoleHelper from './ConsoleHelper';
import Features from './Features';
import './settings.css';

/** Hook events newer than the first set: installed only when this box's Claude Code knows them; never counted as missing. */
interface OptionalHooks { claudeVersion: string | null; installed: string[]; missing: string[]; unavailable: string[] }
interface HookStatus { installed: boolean; events: string[]; missing: string[]; settingsPath?: string; backupPath?: string; tokenEnvSet?: boolean; optional?: OptionalHooks; compat?: { installed: string | null; tested: string; testedOn: string; state: 'tested' | 'newer' | 'older' | 'unknown'; expired: boolean; problem?: string }; configChanges?: Array<{ at: number; session: string; summary: string }> }
/** The session guard's state (server/src/services/sessionGuard.ts): installed, and whether the copy is this CodeWorks' own. */
interface GuardStatus {
  installed: boolean; current: boolean; settingsPath?: string; scriptPath?: string;
  /** A guard entry is in the settings file, even if its file is gone (older servers leave it out). */
  entryPresent?: boolean;
}

function useSave() {
  const saveSettings = useApp((s) => s.saveSettings);
  const [error, setError] = useState('');
  const save = useCallback(async (patch: Partial<Settings>): Promise<boolean> => {
    try { await saveSettings(patch); publish({ t: 'settings' }); setError(''); return true; } catch (e) { setError((e as Error).message); return false; }
  }, [saveSettings]);
  return { save, error };
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="set-row">
      <label className="lbl" htmlFor={`t-${label.replace(/\W+/g, '-')}`}>{label}</label>
      <input id={`t-${label.replace(/\W+/g, '-')}`} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {hint && <span className="muted" style={{ fontSize: 12 }}>{hint}</span>}
    </div>
  );
}

/** Text input with a local draft; commits on blur or Enter. */
function TextSetting({ id, value, placeholder, onCommit, width = 320, type = 'text' }: { id: string; value: string; placeholder?: string; onCommit: (v: string) => void; width?: number; type?: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => { if (draft !== value) onCommit(draft); };
  return <input id={id} type={type} value={draft} placeholder={placeholder} style={{ width, maxWidth: '100%' }} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />;
}

function Appearance({ s }: { s: Settings }) {
  const { save, error } = useSave();
  const [perm, setPerm] = useState<string>(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
  return (
    <section className="card set-card">
      <h3>Appearance and terminal</h3>
      <p className="sub">Changes apply immediately, including in pop-out windows.</p>
      <div className="set-row">
        <label className="lbl">Theme</label>
        <div className="segmented" role="group" aria-label="Theme">
          {(['dark', 'light'] as const).map((t) => <button key={t} className={s.theme === t ? 'on' : ''} onClick={() => void save({ theme: t })}>{t === 'dark' ? 'Dark' : 'Light'}</button>)}
        </div>
      </div>
      <div className="set-row">
        <label className="lbl" htmlFor="set-font">Terminal font family</label>
        <TextSetting id="set-font" value={s.fontFamily} onCommit={(v) => void save({ fontFamily: v })} width={420} />
      </div>
      <div className="set-row">
        <label className="lbl" htmlFor="set-size">Terminal font size</label>
        <input id="set-size" type="number" min={8} max={32} value={s.fontSize} style={{ width: 80 }}
          onChange={(e) => { const n = Number(e.target.value); if (n >= 8 && n <= 32) void save({ fontSize: n }); }} />
        <span className="muted" style={{ fontSize: 12 }}>8 to 32 px</span>
      </div>
      <div className="set-row">
        <label className="lbl">Open links in</label>
        <div className="segmented" role="group" aria-label="Link behavior">
          <button className={s.linkTarget === 'window' ? 'on' : ''} onClick={() => void save({ linkTarget: 'window' })}>New window</button>
          <button className={s.linkTarget === 'tab' ? 'on' : ''} onClick={() => void save({ linkTarget: 'tab' })}>New tab</button>
        </div>
      </div>
      <div className="set-row">
        <label className="lbl" htmlFor="set-host">Hostname for localhost links</label>
        <TextSetting id="set-host" value={s.hostname} placeholder={location.hostname} onCommit={(v) => void save({ hostname: v.trim() })} width={240} />
        <span className="muted" style={{ fontSize: 12 }}>Used when http://localhost:PORT in the terminal is rewritten to the preview port.</span>
      </div>
      <Toggle label="Copy on select" hint="Selecting text in the terminal copies it." checked={s.copyOnSelect} onChange={(v) => void save({ copyOnSelect: v })} />
      <div className="set-row">
        <label className="lbl">Ctrl+V in the Terminal</label>
        <div className="segmented" role="group" aria-label="Ctrl+V in the Terminal" data-testid="set-ctrlv">
          <button className={s.terminalCtrlV !== 'key' ? 'on' : ''} aria-pressed={s.terminalCtrlV !== 'key'} onClick={() => void save({ terminalCtrlV: 'paste' })}>Paste</button>
          <button className={s.terminalCtrlV === 'key' ? 'on' : ''} aria-pressed={s.terminalCtrlV === 'key'} onClick={() => void save({ terminalCtrlV: 'key' })}>Send to the program</button>
        </div>
        <span className="muted" style={{ fontSize: 12 }}>Paste: Ctrl+V pastes your PC's clipboard, like Windows Terminal. Send to the program: Ctrl+V goes to Claude Code as a key. Ctrl+Shift+V always pastes.</span>
      </div>
      <div className="set-row">
        <label className="lbl">New sessions start with</label>
        <select aria-label="Default model" value={s.defaultModel ?? 'opus'} onChange={(e) => void save({ defaultModel: e.target.value } as never)}>
          <option value="opus">Opus (latest)</option><option value="sonnet">Sonnet</option><option value="haiku">Haiku</option>
        </select>
        <select aria-label="Default mode" value={s.defaultMode ?? 'auto'} onChange={(e) => void save({ defaultMode: e.target.value } as never)}>
          <option value="manual">Ask me first</option><option value="acceptEdits">Accept edits</option><option value="auto">Auto</option><option value="plan">Plan only</option><option value="bypassPermissions">Bypass</option>
        </select>
        <select aria-label="Default effort" value={s.defaultEffort ?? 'high'} onChange={(e) => void save({ defaultEffort: e.target.value } as never)}>
          <option value="low">Low effort</option><option value="medium">Medium effort</option><option value="high">High effort</option><option value="xhigh">Extra high effort</option><option value="max">Max effort</option>
        </select>
      </div>
      <Toggle label="Allow Bypass mode in new and resumed sessions" hint="Adds Bypass to each session's mode menu (Claude Code's --allow-dangerously-skip-permissions). Sessions still start in the mode you pick." checked={(s as { allowBypass?: boolean }).allowBypass !== false} onChange={(v) => void save({ allowBypass: v } as never)} />
      <Toggle label="Start sessions as Coordinator sessions" hint="On: Coordinator is ticked to begin with in New session, New project and Interview me, and Resume brings back a conversation CodeWorks has no record of as one: an Opus coordinator you talk to, which hands all the work to background agents. Untick the box when starting for a plain session." checked={!!(s as { coordinator?: boolean }).coordinator} onChange={(v) => void save({ coordinator: v } as never)} />
      <Toggle label="Start sessions with Remote Control" hint="Also lets you drive new sessions from the Claude app on your phone or claude.ai. You can still change it per session when starting." checked={!!(s as { remoteControl?: boolean }).remoteControl} onChange={(v) => void save({ remoteControl: v } as never)} />
      {!document.body.classList.contains('win') && <Toggle label="Sounds" hint="A short chime when a session needs you." checked={s.sounds} onChange={(v) => void save({ sounds: v })} />}{/* 2.0 never plays sound (the owner) */}
      <Toggle label="Browser notifications" hint="Desktop notification when a session needs you." checked={s.notifications} onChange={(v) => void save({ notifications: v })} />
      <div className="set-row">
        <label className="lbl">Notification permission</label>
        <span className={`status ${perm === 'granted' ? 'working' : perm === 'denied' ? 'failed' : 'idle'}`} data-testid="notif-perm">{perm}</span>
        <button className="btn sm" disabled={perm === 'granted' || perm === 'unsupported'} onClick={() => void Notification.requestPermission().then(setPerm)}>Request permission</button>
        {perm === 'denied' && <span className="muted" style={{ fontSize: 12 }}>Blocked: allow notifications for this site in the browser's site settings.</span>}
      </div>
      {error && <div className="set-err" role="alert">{error}</div>}
    </section>
  );
}

function Roots({ s }: { s: Settings }) {
  const { save, error } = useSave();
  const [roots, setRoots] = useState(s.projectRoots);
  const [add, setAdd] = useState('');
  const dirty = JSON.stringify(roots) !== JSON.stringify(s.projectRoots);
  useEffect(() => setRoots(s.projectRoots), [s.projectRoots]);
  const addRoot = () => { const v = add.trim(); if (v && !roots.includes(v)) setRoots([...roots, v]); setAdd(''); };
  return (
    <section className="card set-card">
      <h3>Project roots</h3>
      <p className="sub">Folders CodeWorks scans for projects. Everything under them can be browsed and used as a session folder. {PROFILE.projectRootsAllowed}</p>
      <div className="set-list">
        {roots.map((r, i) => (
          <div key={r + i} className="row">
            <code className="grow ellipsis" title={r}>{r}</code>
            <button className="btn sm danger" aria-label={`Remove ${r}`} onClick={() => setRoots(roots.filter((_, j) => j !== i))}>Remove</button>
          </div>
        ))}
        {!roots.length && <span className="muted">No roots: the project list will be empty.</span>}
        <div className="row">
          <input aria-label="New project root" className="grow" placeholder={PROFILE.projectRootExample} value={add} onChange={(e) => setAdd(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addRoot()} />
          <button className="btn sm" disabled={!add.trim()} onClick={addRoot}>Add</button>
        </div>
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn primary" disabled={!dirty} onClick={() => void save({ projectRoots: roots }).then((ok) => ok && void useApp.getState().loadProjects())}>Save roots</button>
        {dirty && <button className="btn ghost" onClick={() => setRoots(s.projectRoots)}>Revert</button>}
      </div>
      {error && <div className="set-err" role="alert">{error}</div>}
    </section>
  );
}

function Snippets({ s }: { s: Settings }) {
  const { save, error } = useSave();
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const list = s.snippets;
  const edit = (i: number, patch: Partial<{ name: string; text: string }>) => void save({ snippets: list.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  return (
    <section className="card set-card">
      <h3>Snippets</h3>
      <p className="sub">Reusable prompt text. Insert them from the Prompt panel's Snippets menu.</p>
      <div className="set-list">
        {list.map((sn, i) => (
          <div key={i} className="set-snip">
            <TextSetting id={`sn-name-${i}`} value={sn.name} width={150} onCommit={(v) => v.trim() && edit(i, { name: v.trim() })} />
            <SnipText value={sn.text} onCommit={(v) => edit(i, { text: v })} />
            <button className="btn sm danger" aria-label={`Delete snippet ${sn.name}`} onClick={() => void save({ snippets: list.filter((_, j) => j !== i) })}>Delete</button>
          </div>
        ))}
        {!list.length && <span className="muted">No snippets yet.</span>}
        <div className="set-snip">
          <input aria-label="New snippet name" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
          <textarea aria-label="New snippet text" rows={2} placeholder="Text to insert" value={text} onChange={(e) => setText(e.target.value)} style={{ fontFamily: 'var(--mono)', fontSize: 12 }} />
          <button className="btn sm primary" disabled={!name.trim() || !text.trim()} onClick={() => void save({ snippets: [...list.filter((x) => x.name !== name.trim()), { name: name.trim(), text }] }).then((ok) => { if (ok) { setName(''); setText(''); } })}>Add</button>
        </div>
      </div>
      {error && <div className="set-err" role="alert">{error}</div>}
    </section>
  );
}

function SnipText({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [d, setD] = useState(value);
  useEffect(() => setD(value), [value]);
  return <textarea aria-label="Snippet text" rows={2} value={d} onChange={(e) => setD(e.target.value)} onBlur={() => d !== value && onCommit(d)} />;
}

/**
 * The newer hook events, in a quiet colour: they are extras, so an install without them is whole and nothing here warns.
 * An older Claude Code (or one whose version couldn't be read) gets none of them on purpose, since it would meet names it doesn't know.
 */
function OptionalRows({ o }: { o: OptionalHooks }) {
  const total = o.installed.length + o.missing.length + o.unavailable.length;
  return (
    <div className="set-row" data-testid="hooks-optional">
      <label className="lbl">Newer events</label>
      <span className="muted" style={{ fontSize: 12 }}>
        {o.installed.length} of {total} installed{o.claudeVersion ? ` (Claude Code ${o.claudeVersion.split(' ')[0]})` : ' (Claude Code\'s version is unknown)'}
        {o.missing.length > 0 && `; Reinstall adds ${o.missing.join(', ')}`}
        {o.unavailable.length > 0 && `; ${o.unavailable.length} need a newer Claude Code: ${o.unavailable.join(', ')}`}
      </span>
    </div>
  );
}

function Hooks() {
  const [st, setSt] = useState<HookStatus | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // "Can CodeWorks hear Claude?" (server/src/services/hearing.ts): the keys compared with CodeWorks' own and the refused
  // calls. Looked at again (read-only) each time the card loads; the regular check's news comes through the store.
  const live = useApp((a) => a.hearing);
  const [asked, setAsked] = useState<HearingState | null>(null);
  const hear = live && (!asked || live.at >= asked.at) ? live : asked;
  const refresh = useCallback(async () => {
    try { setSt(await api<HookStatus>('/api/hooks/status')); setUnavailable(false); setError(''); } catch (e) {
      if (e instanceof ApiError && e.status === 404) setUnavailable(true); else setError((e as Error).message);
    }
    try { const h = await api<unknown>('/api/hearing?recheck=1'); if (isHearing(h)) setAsked(h); } catch { /* an older CodeWorks: no key rows */ }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const act = async (path: string) => {
    setBusy(true); setError('');
    try { await api(path, { method: 'POST', body: {} }); await refresh(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  // A key or port problem (or hooks of the kind before session keys): every hook may be there, yet calls are refused or sent elsewhere.
  const keyTrouble = !!hear && hear.problems.some((p) => p.code === 'settings-key' || p.code === 'file-key' || p.code === 'hooks-old' || p.code === 'port' || p.code === 'refused');
  return (
    <section className="card set-card" data-card="hooks">
      <h3>Claude Code hooks</h3>
      <p className="sub">Hooks let Claude Code report tool calls and prompts to CodeWorks. The installer edits ~/.claude/settings.json (a backup is kept).</p>
      {unavailable ? <div className="muted">Hook installer not available.</div> : !st ? <div className="muted">Checking…</div> : (
        <>
          <div className="set-row">
            <label className="lbl">Status</label>
            {st.installed && keyTrouble
              ? <span className="status needs_input" data-testid="hooks-cant-hear">Installed, but CodeWorks can't hear them</span>
              : <span className={`status ${st.installed ? 'working' : 'needs_input'}`}>{st.installed ? 'Installed' : st.missing.length && st.events.length ? 'Partly installed' : 'Not installed'}</span>}
            <span className="muted" style={{ fontSize: 12 }}>{st.events.length} events registered{st.missing.length ? `, ${st.missing.length} missing` : ''}</span>
          </div>
          {st.missing.length > 0 && <div className="set-row"><label className="lbl">Missing events</label><span className="mono" style={{ fontSize: 12 }}>{st.missing.join(', ')}</span></div>}
          {st.compat && (
            <div className="set-row" data-testid="hooks-compat"><label className="lbl">Claude Code</label>
              <span className="muted" style={{ fontSize: 12 }}>
                {st.compat.installed ? `${st.compat.installed} installed` : 'version unknown'} · this CodeWorks was tested with {st.compat.tested} ({st.compat.testedOn})
                {st.compat.state === 'newer' && '. The installed one is newer than tested: it may change what CodeWorks reads from it.'}
                {st.compat.expired && ' The tested version\'s date has passed.'}
                {st.compat.problem && ` ${st.compat.problem}`}
              </span>
            </div>
          )}
          {st.optional && <OptionalRows o={st.optional} />}
          {st.configChanges && st.configChanges.length > 0 && (
            <div className="set-row" data-testid="hooks-config-changes"><label className="lbl">Settings changes</label>
              <span className="muted" style={{ fontSize: 12 }}>Last seen {new Date(st.configChanges[0].at).toLocaleString()}: {st.configChanges[0].summary}</span></div>
          )}
          <div className="set-row"><label className="lbl">Token env var</label><span className={`status ${st.tokenEnvSet ? 'working' : 'idle'}`}>{st.tokenEnvSet ? 'Set' : 'Not set'}</span></div>
          {hear && <HearingRows h={hear} />}
          {st.settingsPath && <div className="set-row"><label className="lbl">Settings file</label><code style={{ fontSize: 12 }}>{st.settingsPath}</code></div>}
          {st.backupPath && <div className="set-row"><label className="lbl">Backup</label><code style={{ fontSize: 12 }}>{st.backupPath}</code></div>}
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn primary" disabled={busy} onClick={() => void act('/api/hooks/install')}>{st.installed ? 'Reinstall' : 'Install'}</button>
            <button className="btn danger" disabled={busy || (!st.installed && !st.events.length)} onClick={() => void act('/api/hooks/uninstall')}>Remove</button>
          </div>
        </>
      )}
      {error && <div className="set-err" role="alert">{error}</div>}
      <Guard />
    </section>
  );
}

/**
 * The session guard: a check Claude Code runs before each shell command, refusing the ones that would end every session
 * (server/src/guard/session-guard.mjs). Off until the owner installs it here.
 */
function Guard() {
  const [st, setSt] = useState<GuardStatus | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    try {
      const r = await api<GuardStatus>('/api/hooks/guard/status');
      if (typeof r?.installed !== 'boolean') { setUnavailable(true); return; }
      setSt(r); setUnavailable(false); setError('');
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setUnavailable(true); else setError((e as Error).message);
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const act = async (path: string) => {
    setBusy(true); setError('');
    try { await api(path, { method: 'POST', body: {} }); await refresh(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const androidOn = useFeatureOn('android-tools'); // adb is named only while Android tools is on
  const orphan = !!st && !st.installed && !!st.entryPresent;
  const label = !st ? '' : orphan ? 'Entry present, guard file missing' : !st.installed ? 'Off' : st.current ? 'On' : 'On, older copy';
  return (
    <div className="set-guard" data-part="guard">
      <h4>Session guard</h4>
      <p className="sub">Refuses commands that would end every session: tmux kill-server, ending a CodeWorks session other than the one asking, pkill or killall aimed at tmux{androidOn ? ', Claude or adb, and adb kill-server' : ' or Claude'}. Claude is told to ask you with a question card instead. Sessions that are already running may only pick it up once restarted.</p>
      {unavailable ? <div className="muted">Session guard not available.</div> : !st ? <div className="muted">Checking…</div> : (
        <>
          <div className="set-row">
            <label className="lbl">Status</label>
            <span className={`status ${st.installed && st.current ? 'working' : st.installed || orphan ? 'needs_input' : 'idle'}`}>{label}</span>
            {st.installed && !st.current && <span className="muted" style={{ fontSize: 12 }}>CodeWorks has a newer guard: click Update guard.</span>}
            {orphan && <span className="muted" style={{ fontSize: 12 }}>The guard's entry is in Claude Code's settings but its file is gone, so nothing is checked: click Install guard to put the file back, or Remove guard to take the entry out.</span>}
          </div>
          {st.scriptPath && <div className="set-row"><label className="lbl">Guard file</label><code style={{ fontSize: 12 }}>{st.scriptPath}</code></div>}
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn primary" disabled={busy || (st.installed && st.current)} onClick={() => void act('/api/hooks/guard/install')}>{st.installed ? 'Update guard' : 'Install guard'}</button>
            <button className="btn danger" disabled={busy || !(st.installed || st.entryPresent)} onClick={() => void act('/api/hooks/guard/uninstall')}>Remove guard</button>
          </div>
        </>
      )}
      {error && <div className="set-err" role="alert">{error}</div>}
    </div>
  );
}

/** The hooks card's key rows: both keys against CodeWorks' own, the port, and the calls refused for a wrong key. */
function HearingRows({ h }: { h: HearingState }) {
  const settingsKey = keyWords(h.settingsKey);
  const fileKey = keyWords(h.fileKey);
  const total = h.refused.hooks + h.refused.bridge;
  return (
    <>
      <div className="set-row" data-testid="hooks-settings-key"><label className="lbl">Key in the settings</label><span className={`status ${settingsKey.good ? 'working' : 'needs_input'}`}>{settingsKey.text}</span><span className="muted" style={{ fontSize: 12 }}>The bridge mod uses it; a session reads it when it starts</span></div>
      <div className="set-row" data-testid="hooks-file-key"><label className="lbl">Key file the hooks send</label><span className={`status ${fileKey.good ? 'working' : 'needs_input'}`}>{fileKey.text}</span>{h.keyFile && <code style={{ fontSize: 12 }}>{h.keyFile}</code>}</div>
      {h.otherPorts.length > 0 && <div className="set-row" data-testid="hooks-port"><label className="lbl">Port</label><span className="status needs_input">The hooks send to {h.otherPorts.join(', ')}; this CodeWorks listens on {h.port}</span></div>}
      <div className="set-row" data-testid="hooks-refused">
        <label className="lbl">Refused calls</label>
        <span className={`status ${h.refused.recent ? 'needs_input' : 'idle'}`}>{total ? `${total} for a wrong key since CodeWorks started` : 'None'}</span>
        {total > 0 && <span className="muted" style={{ fontSize: 12 }}>{h.refused.hooks} hooks, {h.refused.bridge} bridge{h.refused.lastAt ? `, last at ${clock(h.refused.lastAt)}` : ''}</span>}
      </div>
      {h.refused.recent > 0 && <div className="set-row muted" style={{ fontSize: 12 }}>Refused calls are counted for CodeWorks as a whole, not by session. A session that started with a wrong key keeps it: after Reinstall, restart any session whose Heard line says its bridge has gone quiet.</div>}
      <div className="set-row muted" style={{ fontSize: 12 }}>CodeWorks looks at the hooks and keys every minute (it only reads, never changes them). Last look: {clock(h.at)}.</div>
    </>
  );
}

/** The shortest new password the server takes (POST /api/password): 12. */
export const MIN_PASSWORD = 12;

/** What is wrong with the new password as typed so far ('' when nothing is), in the server's own words. */
export function passwordProblem(next: string, conf: string): string {
  if (next && next.length < MIN_PASSWORD) return `New password must be at least ${MIN_PASSWORD} characters`;
  if (conf && conf !== next) return 'Passwords do not match';
  return '';
}

function Password() {
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [conf, setConf] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const problem = passwordProblem(next, conf);
  const submit = async () => {
    setBusy(true); setError('');
    try { await api('/api/password', { body: { current: cur, next } }); location.reload(); } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return (
    <section className="card set-card">
      <h3>Change password</h3>
      <p className="sub">You will be signed out afterwards and sign in with the new password.</p>
      <form onSubmit={(e) => { e.preventDefault(); if (!problem && cur && next && conf) void submit(); }} style={{ display: 'grid', gap: 8, maxWidth: 360 }}>
        <input type="password" aria-label="Current password" placeholder="Current password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} />
        <input type="password" aria-label="New password" placeholder={`New password (${MIN_PASSWORD}+ characters)`} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        <input type="password" aria-label="Confirm new password" placeholder="Confirm new password" autoComplete="new-password" value={conf} onChange={(e) => setConf(e.target.value)} />
        <div><button className="btn primary" type="submit" disabled={busy || !cur || !next || !conf || !!problem}>Change password</button></div>
      </form>
      {(problem || error) && <div className="set-err" role="alert">{problem || error}</div>}
    </section>
  );
}

export default function SettingsPanel() {
  const s = useApp((st) => st.settings);
  const boxesOn = useFeatureOn('remote-boxes'); // Settings › Features › Other boxes
  return (
    <div className="panel" aria-label="Settings">
      <div className="panel-body">
        {!s ? <div className="empty">Loading settings…</div> : (
          <div className="set-wrap">
            <Appearance s={s} />
            <Accessibility />
            {IS_CLEAN && <ClaudeSignIn />}
            <ClaudeAccounts />
            <Roots s={s} />
            {boxesOn && <Boxes />}
            <ConsoleHelper />
            <Features />
            <Snippets s={s} />
            <Hooks />
            <LogoAndAbout />
            <Password />
          </div>
        )}
      </div>
    </div>
  );
}

function LogoAndAbout() {
  const [v, setV] = useState<LogoVariant>(logoVariant());
  const pick = (x: LogoVariant) => { try { localStorage.setItem('cw-logo', x); } catch { /* storage blocked */ } setV(x); window.dispatchEvent(new Event('cw-logo')); };
  return (
    <section className="card set-card">
      <h3>Logo and about</h3>
      <p className="muted">Pick the CodeWorks logo you like best. It is used in the title bar.</p>
      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
        {(['spark', 'prism', 'orbit'] as LogoVariant[]).map((x) => (
          <button key={x} className="btn" onClick={() => pick(x)} style={{ flexDirection: 'column', padding: 14, gap: 8, outline: v === x ? '3px solid var(--accent)' : 'none' }}>
            <Logo size={72} variant={x} /><span style={{ textTransform: 'capitalize' }}>{x}{v === x ? ' ✓' : ''}</span>
          </button>
        ))}
      </div>
      <p style={{ marginTop: 14 }}><strong>CodeWorks {VERSION}</strong> · Claude Code command center on {BOX}</p>
    </section>
  );
}
