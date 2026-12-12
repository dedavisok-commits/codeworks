import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Popover, PopoverSurface, PopoverTrigger, Spinner, Tab, TabList, Text, makeStyles, tokens } from '@fluentui/react-components';
import { ArrowSync16Regular, Storage20Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import type { SessionView, TempDetail, TempList, TempRow, TempState } from '../../lib/types';
import { labelFor } from '../Shell';
import { launchFolderOf, projectOfCwd } from './folderBrowser';
import { ago } from './actions';
import {
  TEMP_ALERT_PERCENT, fmtBytes, fmtCount, limitLine, patternLine, projectShares, sessionShare, shareLabel, tempColor, tempGaugeBlocked,
} from './tempSpace';
import { STATE_WORD, TOP_COUNT, capRemovable, pickLine, requestOf, rowName, rowNote, sendTempCleanup, targetOf, topPicks, type TempPick } from './tempList';

/**
 * Temp space (parts/tempSpace.ts): the Conversation window's Temp gauge (how full /tmp is against the owner's limit, and
 * this session's share) and the top bar's pill (quiet, then a flashing alert from TEMP_ALERT_PERCENT). A click on either
 * opens the Temp space list: every session across all projects, biggest first, each with its Clean up (parts/tempList.ts).
 */

/** How often an open list looks again: a session's state moves on faster than the 10-minute measurement. */
const LIST_EVERY_MS = 15_000;
/** Rows drawn at once; the rest are summed in one line, so a box with hundreds of old folders stays quick to read. */
const LIST_ROWS = 60;
const STATE_COLOR: Record<TempRow['state'], string> = { running: '#22c55e', idle: '#60a5fa', ended: '#94a3b8', unsure: '#f59e0b' };

const useStyles = makeStyles({
  pop: { width: '760px', maxWidth: 'calc(90vw / var(--cw-scale, 1))', display: 'grid', gap: '10px', maxHeight: 'calc(70dvh / var(--cw-scale, 1))', overflowY: 'auto' },
  track: { height: '10px', borderRadius: '5px', background: tokens.colorNeutralStroke2, overflow: 'hidden' },
  mini: { height: '6px', width: '44px', flexShrink: 0, borderRadius: '3px', background: tokens.colorNeutralStroke2, overflow: 'hidden' },
  muted: { color: tokens.colorNeutralForeground3 },
  list: { display: 'grid', gridTemplateColumns: '1fr auto auto', gap: '2px 12px', fontSize: tokens.fontSizeBase200, alignItems: 'baseline' },
  name: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
  row: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  rows: { display: 'grid', gap: '2px', fontSize: tokens.fontSizeBase200 },
  tempRow: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.6fr) 62px 70px 80px', columnGap: '10px', alignItems: 'center', padding: '3px 4px', borderTop: `1px solid ${tokens.colorNeutralStroke3}` },
  note: { gridColumn: '1 / -1', color: tokens.colorNeutralForeground3 },
  size: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
  ask: { display: 'grid', gap: '6px', padding: '8px 10px', borderRadius: '6px', border: `1px solid ${tokens.colorBrandStroke1}`, background: tokens.colorNeutralBackground3 },
});

/** The project folder a session was started in (as Error cleanup takes it), or null. */
export function useSessionProject(session: SessionView): string | null {
  const projects = useApp((a) => a.projects);
  return projectOfCwd(projects, launchFolderOf(session))?.path ?? null;
}

/** A session id's label, when CodeWorks knows the session. */
function useLabel(): (id: string) => string | null {
  const sessions = useApp((a) => a.sessions);
  const projects = useApp((a) => a.projects);
  return (id) => { const v = sessions.find((x) => x.id === id); return v ? labelFor(v, projects) : null; };
}

/** Measure again now (the server skips it when a walk started within the last 30 s). */
export const refreshTemp = () => api('/api/temp-space/refresh', { method: 'POST' });

/** The compact gauge in the Conversation toolbar: "Temp [bar] 39% · this session 1.2 GB". */
export function TempMeter({ session }: { session: SessionView }) {
  const s = useStyles();
  const t = useApp((a) => a.tempSpace);
  const [open, setOpen] = useState(false);
  const blocked = tempGaugeBlocked(session);
  if (blocked) return null;
  const p = t?.limit?.percent ?? null;
  const mine = sessionShare(t, session.id);
  const tip = `Temp space (${t?.root ?? '/tmp'}): ${limitLine(t)}${t?.walkedAt ? ` · this session holds ${fmtBytes(mine?.bytes ?? 0)}` : ''}. Click for every session and who holds it.`;
  return (
    <Popover open={open} onOpenChange={(_, d) => setOpen(d.open)} positioning="above-end" withArrow>
      <PopoverTrigger disableButtonEnhancement>
        <span role="button" tabIndex={0} data-testid="temp-meter" data-percent={p ?? ''} title={tip} aria-label="Temp space gauge: show details"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '2px 6px', borderRadius: 4, cursor: 'pointer', whiteSpace: 'nowrap' }}>
          <Storage20Regular style={{ color: tempColor(p), flexShrink: 0 }} />
          <Text size={200} className={s.muted}>Temp</Text>
          <span className={s.mini}><span style={{ display: 'block', width: `${Math.min(100, p ?? 0)}%`, height: '100%', background: tempColor(p) }} /></span>
          <Text size={200} weight="semibold" data-testid="temp-meter-percent">{p === null ? '–' : `${Math.round(p)}%`}</Text>
          {t?.walkedAt ? <Text size={200} className={s.muted} data-testid="temp-meter-mine">· this session {fmtBytes(mine?.bytes ?? 0)}</Text> : null}
        </span>
      </PopoverTrigger>
      <PopoverSurface>{open && <TempPopup session={session} />}</PopoverSurface>
    </Popover>
  );
}

function LimitBar({ t }: { t: TempState | null }) {
  const s = useStyles();
  const p = t?.limit?.percent ?? null;
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      <div className={s.row} style={{ justifyContent: 'space-between' }}>
        <Text weight="semibold">Temp space ({t?.root ?? '/tmp'})</Text>
        <Text data-testid="temp-limit-line">{limitLine(t)}</Text>
      </div>
      <div className={s.track}><div style={{ width: `${Math.min(100, p ?? 0)}%`, height: '100%', background: tempColor(p) }} /></div>
      {t?.limit?.note && <Text size={200} className={s.muted}>{t.limit.note}</Text>}
      {t?.limit?.fileLimit ? <Text size={200} className={s.muted}>Files: {fmtCount(t.limit.files ?? 0)} of {fmtCount(t.limit.fileLimit)}</Text> : null}
    </div>
  );
}

function Measured({ t }: { t: TempState | null }) {
  const s = useStyles();
  const [asked, setAsked] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const now = Date.now();
  return (
    <div className={s.row}>
      <Text size={200} className={s.muted} data-testid="temp-measured">
        {t?.walking ? 'Measuring now…' : t?.walkedAt ? `Measured ${ago(t.walkedAt, now)}${t.took !== undefined ? ` (took ${(t.took / 1000).toFixed(1)} s)` : ''}` : 'Not measured yet'}
        {t?.at ? ` · limit read ${ago(t.at, now)}` : ''}. Measured every 10 minutes; the limit every minute.
      </Text>
      <Button size="small" icon={t?.walking ? <Spinner size="extra-tiny" /> : <ArrowSync16Regular />} disabled={!!t?.walking || asked} data-testid="temp-refresh"
        onClick={() => { setAsked(true); void refreshTemp().finally(() => { timer.current = setTimeout(() => setAsked(false), 30_000); }); }}>Measure now</Button>
      {t?.error && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>{t.error}</Text>}
    </div>
  );
}

function Loose({ t, likely }: { t: TempState; likely?: TempList['likely'] }) {
  const s = useStyles();
  const now = Date.now();
  const from = (pattern: string) => likely?.find((x) => x.pattern === pattern)?.project;
  if (!t.loose.count) return <Text size={200} className={s.muted}>No loose temp files: everything is in a session&apos;s folder.</Text>;
  return (
    <div style={{ display: 'grid', gap: 4 }} data-testid="temp-loose">
      <Text weight="semibold">Temp files no session holds: {fmtBytes(t.loose.bytes)} in {fmtCount(t.loose.count)} entries</Text>
      <Text size={200} className={s.muted}>Files and folders right in {t.root} (not in a session&apos;s folder), such as ones tests made and didn&apos;t remove. Biggest name patterns, &quot;…&quot; standing for the part that changes:</Text>
      <div style={{ display: 'grid', gap: 1, fontSize: tokens.fontSizeBase200 }}>
        {t.loose.patterns.map((p) => {
          const line = patternLine(p, t.root, now);
          const project = from(p.pattern);
          return <span key={p.pattern} className={s.name} title={line}>{line}{project && <span className={s.muted} data-testid="temp-likely" title="The name holds this project's name. That is all CodeWorks goes on."> · likely {project}</span>}</span>;
        })}
        {t.loose.more > 0 && <span className={s.muted}>and {fmtCount(t.loose.more)} smaller patterns</span>}
      </div>
      {t.system.count > 0 && <Text size={200} className={s.muted}>Not listed: programs&apos; own working entries (tmux, ssh, the desktop, browser profiles), {fmtCount(t.system.count)} holding {fmtBytes(t.system.bytes)}. Removing one breaks a running program.</Text>}
    </div>
  );
}

/** The gauge's details: the limit, this session's biggest items, the project's sessions, the loose files. */
export function TempDetails({ session }: { session: SessionView }) {
  const s = useStyles();
  const t = useApp((a) => a.tempSpace);
  const project = useSessionProject(session);
  const label = useLabel();
  const [d, setD] = useState<TempDetail | null>(null);
  useEffect(() => {
    let live = true;
    api<TempDetail>(`/api/temp-space/session/${encodeURIComponent(session.id)}`).then((r) => { if (live) setD(r); }).catch(() => undefined);
    return () => { live = false; };
  }, [session.id, t?.walkedAt]);
  const shares = projectShares(t, project, session.id);
  const now = Date.now();
  const total = shares.reduce((n, x) => n + x.bytes, 0);
  return (
    <div className={s.pop} data-testid="temp-details">
      <LimitBar t={t} />
      {t?.walkedAt ? <>
        <div style={{ display: 'grid', gap: 4 }}>
          <Text weight="semibold">This session: {fmtBytes(sessionShare(t, session.id)?.bytes ?? 0)}</Text>
          {d?.session ? <>
            <Text size={200} className={s.muted} style={{ wordBreak: 'break-all' }}>{d.session.folder}</Text>
            <div className={s.list} data-testid="temp-items">
              {d.session.items.slice(0, 6).flatMap((it) => [it, ...(it.inside ?? []).slice(0, 2).map((c) => ({ ...c, sub: true }))]).map((it) => [
                <span key={`${it.path}n`} className={s.name} title={it.path} style={'sub' in it ? { paddingLeft: 16 } : undefined}>{'sub' in it ? `↳ ${it.path.split('/').slice(1).join('/')}` : it.path}</span>,
                <span key={`${it.path}b`} className={'sub' in it ? s.muted : undefined}>{fmtBytes(it.bytes)}</span>,
                <span key={`${it.path}m`} className={s.muted}>{ago(it.newest, now)}</span>,
              ])}
            </div>
          </> : <Text size={200} className={s.muted}>{d ? 'No temp folder of its own found in the last measurement.' : 'Loading…'}</Text>}
        </div>
        {project && <div style={{ display: 'grid', gap: 4 }}>
          <Text weight="semibold">This project&apos;s sessions: {fmtBytes(total)} in {fmtCount(shares.length)} {shares.length === 1 ? 'folder' : 'folders'}</Text>
          <div className={s.list} data-testid="temp-shares">
            {shares.slice(0, 12).map((x) => [
              <span key={`${x.id}n`} className={s.name} title={`${t.base}/${x.slug}/${x.id}`} style={x.id === session.id ? { fontWeight: 700 } : undefined}>{shareLabel(x, label, project)}{x.id === session.id ? ' (this one)' : ''}</span>,
              <span key={`${x.id}b`}>{fmtBytes(x.bytes)}</span>,
              <span key={`${x.id}m`} className={s.muted}>{ago(x.newest, now)}</span>,
            ])}
          </div>
          {shares.length > 12 && <Text size={200} className={s.muted}>and {fmtCount(shares.length - 12)} smaller ones</Text>}
        </div>}
        <Loose t={t} />
        {t.shared.bytes > 0 && <Text size={200} className={s.muted}>Claude Code&apos;s own shared temp files (in no session&apos;s folder): {fmtBytes(t.shared.bytes)}</Text>}
        {t.unseen > (t.limit?.used ?? 0) * 0.02 && <Text size={200} className={s.muted}>Not found by the walk: {fmtBytes(t.unseen)} (files deleted while still open, folders CodeWorks can&apos;t read, or what came in since).</Text>}
      </> : null}
      <Measured t={t} />
      <Text size={200} className={s.muted}>Temp cleanup, beside Error cleanup, asks this session&apos;s Claude to clear out what it no longer needs and to make its tests clean up after themselves.</Text>
    </div>
  );
}

/** One row of the list: project, session, size, state, its Clean up or nothing; under it, what became of the request or why there is no button. */
function ListRow({ r, label, busy, error, onClean }: { r: TempRow; label: (id: string) => string | null; busy: boolean; error?: string; onClean: (r: TempRow) => void }) {
  const s = useStyles();
  const name = rowName(r, label);
  const note = error ?? rowNote(r, label);
  const target = targetOf(r, label);
  const q = requestOf(r)?.state;
  const stuck = q === 'waiting' || q === 'failed'; // a second press would only add a job behind it
  return (
    <div className={s.tempRow} data-testid="temp-row" data-id={r.id} data-state={r.state}>
      <span className={s.name} title={r.project ?? 'Not in a project'}>{r.projectName ?? 'No project'}</span>
      <span className={s.name} title={`${r.folder}\n${fmtCount(r.files)} files and folders, last changed ${ago(r.newest, Date.now())}`}>{name}{r.hidden ? ' (hidden)' : ''}</span>
      <span className={s.size}>{fmtBytes(r.bytes)}</span>
      <span style={{ color: STATE_COLOR[r.state], whiteSpace: 'nowrap' }}>{STATE_WORD[r.state]}</span>
      <span>{target && !r.handsOff && <Button size="small" disabled={busy || stuck} data-testid="temp-row-clean" data-target={target.id}
        title={`Send ${target.name} the Temp cleanup request, without opening it. It waits its turn in that session's Up next list.`} onClick={() => onClean(r)}>{busy ? 'Sending…' : q === 'waiting' ? 'Waiting' : q === 'failed' ? "Didn't send" : 'Clean up'}</Button>}</span>
      {note && <span className={s.note} data-testid="temp-row-note" style={error ? { color: tokens.colorPaletteRedForeground1 } : undefined}>{note}</span>}
    </div>
  );
}

/** "Clean up the top 5", pressed: which sessions, and the one question before anything goes. */
function TopAsk({ picks, sending, onYes, onNo }: { picks: TempPick[]; sending: boolean; onYes: () => void; onNo: () => void }) {
  const s = useStyles();
  return (
    <div className={s.ask} data-testid="temp-top-ask">
      <Text weight="semibold">Send the Temp cleanup request to these {fmtCount(picks.length)} {picks.length === 1 ? 'session' : 'sessions'}?</Text>
      <ol style={{ margin: 0, paddingLeft: 20, fontSize: tokens.fontSizeBase200 }}>
        {picks.map((p) => <li key={p.target} data-testid="temp-top-pick" data-target={p.target}>{pickLine(p)}</li>)}
      </ol>
      <Text size={200} className={s.muted}>Each gets its own folder and sizes. A session that is busy gets it when its turn ends.</Text>
      <div className={s.row}>
        <Button size="small" appearance="primary" disabled={sending} data-testid="temp-top-yes" onClick={onYes}>{sending ? 'Sending…' : `Send to ${picks.length === 1 ? 'it' : `these ${fmtCount(picks.length)}`}`}</Button>
        <Button size="small" disabled={sending} data-testid="temp-top-no" onClick={onNo}>Cancel</Button>
      </div>
    </div>
  );
}

/** The Temp space list: every session across all projects, biggest first, and the loose files. */
export function TempEveryone() {
  const s = useStyles();
  const t = useApp((a) => a.tempSpace);
  const label = useLabel();
  const [list, setList] = useState<TempList | null>(null);
  const [failed, setFailed] = useState('');
  const [busy, setBusy] = useState<Set<string>>(new Set()); // the sessions a request is on its way to
  const [errors, setErrors] = useState<Record<string, string>>({}); // by row
  const [asking, setAsking] = useState<TempPick[] | null>(null); // the picks as they were when he pressed: the list below moves on
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState('');
  const live = useRef(true);
  const load = useCallback(() => api<TempList>('/api/temp-space/list')
    .then((r) => { if (live.current) { setList(r); setFailed(''); } })
    .catch((e: Error) => { if (live.current) setFailed(`Couldn't read the list: ${e.message || 'failed'}`); }), []);
  const walkedAt = t?.walkedAt ?? 0;
  useEffect(() => {
    live.current = true;
    void load();
    const timer = setInterval(() => { void load(); }, LIST_EVERY_MS);
    return () => { live.current = false; clearInterval(timer); };
  }, [load, walkedAt]);
  const send = async (id: string, key: string): Promise<string | null> => {
    setBusy((b) => new Set(b).add(id));
    try {
      await sendTempCleanup(id);
      setErrors(({ [key]: _gone, ...rest }) => rest);
      return null;
    } catch (e) {
      const why = `Nothing was sent: ${(e as Error).message || 'failed'}`;
      setErrors((x) => ({ ...x, [key]: why }));
      return why;
    } finally {
      setBusy((b) => { const n = new Set(b); n.delete(id); return n; });
    }
  };
  const clean = (r: TempRow) => {
    const target = targetOf(r, label);
    if (target) void send(target.id, r.id).then(load);
  };
  const picks = list ? topPicks(list, walkedAt, label) : [];
  const sendTop = async () => {
    setSending(true);
    let good = 0;
    const bad: string[] = [];
    for (const p of asking ?? []) {
      const why = await send(p.target, p.target);
      if (why) bad.push(`${p.name}: ${why}`); else good++;
    }
    setSending(false); setAsking(null);
    setDone(`Lined up for ${fmtCount(good)} ${good === 1 ? 'session' : 'sessions'}.${bad.length ? ` ${bad.join(' ')}` : ''}`);
    void load();
  };
  const rows = capRemovable(list?.rows ?? []);
  const shown = rows.slice(0, LIST_ROWS);
  const rest = rows.slice(LIST_ROWS);
  const total = rows.reduce((n, r) => n + r.bytes, 0);
  return (
    <div className={s.pop} data-testid="temp-list">
      <LimitBar t={t} />
      {t?.walkedAt ? <>
        <div className={s.row} style={{ justifyContent: 'space-between' }}>
          <Text weight="semibold">Every session, biggest first: {fmtBytes(total)} in {fmtCount(rows.length)} {rows.length === 1 ? 'folder' : 'folders'}</Text>
          <Button size="small" appearance="primary" disabled={!picks.length || !!asking} data-testid="temp-top"
            title={picks.length ? `Sends the request to the ${fmtCount(picks.length)} biggest ${picks.length === 1 ? 'session' : 'sessions'} that can take one. It shows which first and asks.` : 'No session can take a request now.'}
            onClick={() => { setDone(''); setAsking(picks); }}>Clean up the top {TOP_COUNT}</Button>
        </div>
        {asking && <TopAsk picks={asking} sending={sending} onYes={() => void sendTop()} onNo={() => setAsking(null)} />}
        {done && <Text size={200} data-testid="temp-top-done">{done}</Text>}
        {t.projects.length > 0 && <Text size={200} className={s.muted} data-testid="temp-by-project">By project: {t.projects.slice(0, 8).map((x) => `${x.name} ${fmtBytes(x.bytes)}`).join(' · ')}</Text>}
        {failed && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>{failed}</Text>}
        {!list && !failed && <Text size={200} className={s.muted}>Loading…</Text>}
        {list && !rows.length && <Text size={200} className={s.muted}>No session holds any temp files.</Text>}
        <div className={s.rows} data-testid="temp-rows">
          {shown.map((r) => <ListRow key={`${r.slug}/${r.id}`} r={r} label={label} busy={busy.has(targetOf(r, label)?.id ?? '')} error={errors[r.id]} onClean={clean} />)}
        </div>
        {rest.length > 0 && <Text size={200} className={s.muted}>and {fmtCount(rest.length)} smaller {rest.length === 1 ? 'folder' : 'folders'}, holding {fmtBytes(rest.reduce((n, r) => n + r.bytes, 0))}</Text>}
        {!!list?.boxes && <Text size={200} className={s.muted}>Sessions on other boxes ({fmtCount(list.boxes)} running) aren&apos;t measured here.</Text>}
        <Loose t={t} likely={list?.likely} />
      </> : null}
      <Measured t={t} />
    </div>
  );
}

/** The gauge's popup: every session, and this session's own details. */
function TempPopup({ session }: { session: SessionView }) {
  const [tab, setTab] = useState<'all' | 'this'>('all');
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <TabList size="small" selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as 'all' | 'this')}>
        <Tab value="all" data-testid="temp-tab-all">Every session</Tab>
        <Tab value="this" data-testid="temp-tab-this">This session</Tab>
      </TabList>
      {tab === 'all' ? <TempEveryone /> : <TempDetails session={session} />}
    </div>
  );
}

/**
 * The top bar's pill: quiet while there is room, so the Temp space list is one click away from anywhere (Home included);
 * the flashing red alert from TEMP_ALERT_PERCENT.
 */
export function TempAlert() {
  const t = useApp((a) => a.tempSpace);
  if (!t?.limit && !t?.walkedAt) return null;
  const p = t.limit?.percent ?? 0;
  const alert = !!t.limit && p >= TEMP_ALERT_PERCENT;
  return (
    <Popover positioning="below-end" withArrow>
      <PopoverTrigger disableButtonEnhancement>
        {alert
          ? <Button size="small" className="cw-flash-red" data-testid="temp-alert" title={`Temp space: ${limitLine(t)}. When it is full, every session's commands fail with "Disk quota exceeded". Click for who holds it.`}
            style={{ color: '#fff', border: 'none', fontWeight: 700, flexShrink: 0 }}>
            Temp space {Math.round(p)}% full
          </Button>
          : <Button size="small" appearance="subtle" data-testid="temp-pill" title={`Temp space: ${limitLine(t)}. Click for who holds it.`} style={{ flexShrink: 0, minWidth: 0 }}>
            Temp {t.limit ? `${Math.round(p)}%` : '–'}
          </Button>}
      </PopoverTrigger>
      <PopoverSurface><div data-testid="temp-alert-details"><TempEveryone /></div></PopoverSurface>
    </Popover>
  );
}
