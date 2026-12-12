import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox, Dropdown, Input, MessageBar, MessageBarActions, MessageBarBody, Option, Text, makeStyles, tokens } from '@fluentui/react-components';
import { Pause20Regular, Play20Regular, Delete20Regular, Send20Filled, Search16Regular, ChevronRight12Regular, ChevronDown12Regular } from '@fluentui/react-icons';
import { useApp } from '../../store/app';
import type { SessionView } from '../../lib/types';
import { putInMessageBox } from './messageBox';
import {
  CRASH_ACTIONS_H, CRASH_H, CRASH_LINE_H, LEVELS, LEVEL_NAME, ROW_H, capItems, crashKey, deviceName, filterItems, levelColor, lineKey, lineText,
  logcatMessage, rowOffsets, shownDevice, skipReplayed, useAndroidShared, visibleRange, type Crash, type Item, type Level, type LogLine,
} from './android';

/**
 * Logcat window (Android tools): the phone's log, live, over /ws/logcat (one adb logcat per phone on the server, shared
 * by every viewer). A filter bar over coloured lines; crashes and ANRs as red blocks. Ticked lines or a crash go to
 * Claude through the message box, marked as the phone's text (data, not instructions).
 */

const KEEP = 20_000;
const SCROLLBAR_H = 10;
const COLOR = { red: '#dc2626', amber: '#d97706', default: undefined, muted: tokens.colorNeutralForeground3 } as const;

const useStyles = makeStyles({
  wrap: { display: 'grid', gridTemplateRows: 'auto auto 1fr', height: '100%', minHeight: 0 },
  bar: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', padding: '6px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  list: { overflow: 'auto', minHeight: 0, position: 'relative', fontFamily: tokens.fontFamilyMonospace, fontSize: '12px' },
  line: { position: 'absolute', left: 0, right: 0, display: 'flex', alignItems: 'center', gap: '6px', whiteSpace: 'pre', paddingRight: '10px', ':hover': { background: tokens.colorSubtleBackgroundHover } },
  tick: { width: '14px', height: '14px', margin: '0 2px 0 8px', flexShrink: 0, cursor: 'pointer' },
  crash: { position: 'absolute', left: '4px', right: '4px', borderRadius: '6px', border: '1px solid #dc2626', background: 'rgba(220,38,38,.10)', overflow: 'hidden' },
  crashHead: { height: `${CRASH_H}px`, display: 'flex', alignItems: 'center', gap: '8px', padding: '0 8px', cursor: 'pointer', color: '#dc2626', fontWeight: 700, whiteSpace: 'nowrap' },
  crashLine: { height: `${CRASH_LINE_H}px`, lineHeight: `${CRASH_LINE_H}px`, whiteSpace: 'pre', padding: '0 10px 0 28px', color: '#dc2626' },
  // An open block's lines scroll sideways inside it (long exception messages and frames); the room for that scrollbar
  // (10px, theme.css) comes out of the action row, so the block keeps the height itemHeight gives it.
  crashLines: { overflowX: 'auto', overflowY: 'hidden' },
  crashActions: { height: `${CRASH_ACTIONS_H - SCROLLBAR_H}px`, display: 'flex', alignItems: 'center', gap: '8px', padding: '0 10px 0 28px' },
  muted: { color: tokens.colorNeutralForeground3 },
});

type InMsg = { t: 'lines'; lines: LogLine[] } | { t: 'dropped'; n: number } | { t: 'pids'; package: string; pids: Array<number | string> } | { t: 'crash'; crash: Crash };

/**
 * Process ids the system log says it started for `pkg` ("Start proc 12345:com.example.app/u0a123 for …", also its
 * ":sub" processes). The server polls pidof every 2 s, which misses a process that dies sooner (a crash on launch).
 */
export function startedPids(lines: LogLine[], pkg: string): string[] {
  if (!pkg) return [];
  const out: string[] = [];
  for (const l of lines) {
    if (l.tag !== 'ActivityManager') continue;
    const m = /^Start proc (\d{1,9}):([A-Za-z][\w.]*)(?::[^/\s]*)?\//.exec(l.msg);
    if (m && m[2] === pkg) out.push(m[1]);
  }
  return out;
}

/** Pids the log already shows for `pkg`: its "Start proc" lines and its crashes (a process that is gone by now). */
function knownPids(items: Item[], pkg: string): string[] {
  const lines: LogLine[] = [];
  const out: string[] = [];
  for (const it of items) {
    if (it.line) lines.push(it.line);
    else if (it.crash && it.crash.package === pkg && /^\d{1,9}$/.test(String(it.crash.pid ?? ''))) out.push(String(it.crash.pid));
  }
  return [...out, ...startedPids(lines, pkg)];
}

/** Codes the server closes /ws/logcat with that are worth trying again while the phone is listed: logcat ended, or failed to start. */
const RETRY_CODES = new Set([4000, 4500]);
export const retryDelay = (tries: number) => Math.min(15_000, 1500 * 2 ** tries);

export default function LogcatView({ session }: { session: SessionView }) {
  const s = useStyles();
  const devices = useApp((a) => a.android?.devices) ?? [];
  const ready = devices.filter((d) => d.state === 'device');
  // The phone is picked per worksheet together with the Phone window (the red badge picks the phone it names), so the
  // two windows show the same phone. None picked, or not ready: the one this window already shows while it is ready (so
  // the log isn't wiped when the daily phone connects), else the daily phone the badge names, else the first ready one.
  const picked = useAndroidShared((x) => x.serial[session.id] ?? '');
  const setPicked = useAndroidShared((x) => x.setSerial);
  const shownSerial = useRef('');
  const dev = shownDevice(ready, picked, shownSerial.current);
  shownSerial.current = dev?.serial ?? '';
  const serial = dev?.serial ?? '';

  const pkg = useAndroidShared((x) => x.pkg[session.id] ?? '');
  const setPkg = useAndroidShared((x) => x.setPkg);
  const [minLevel, setMinLevel] = useState<Level>('V');
  const [crashesOnly, setCrashesOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [paused, setPaused] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [waiting, setWaiting] = useState(0); // lines held back while paused
  const [dropped, setDropped] = useState(0);
  const [pids, setPids] = useState<Set<string>>(new Set());
  const [pidsHeard, setPidsHeard] = useState(false); // the server has answered for the app picked
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [conn, setConn] = useState<'connecting' | 'open' | 'closed'>('closed');
  const [note, setNote] = useState<{ intent: 'success' | 'error' | 'warning'; text: string } | null>(null);
  // Why the log stopped (the server closed it with a 4xxx code); cleared when a socket opens again.
  const [stopped, setStopped] = useState<{ serial: string; text: string; retrying: boolean } | null>(null);
  const kick = useRef<(() => void) | null>(null); // Reconnect now

  const seq = useRef(0);
  const held = useRef<Item[]>([]);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const wsRef = useRef<WebSocket | null>(null);
  const pkgRef = useRef(pkg);
  pkgRef.current = pkg;

  const learnPids = (more: string[]) => { if (more.length) setPids((cur) => (more.every((p) => cur.has(p)) ? cur : new Set([...cur, ...more]))); };
  const add = (more: Item[]) => {
    if (pausedRef.current) { held.current = capItems(held.current.concat(more), KEEP); setWaiting(held.current.length); return; }
    setItems((cur) => capItems(cur.concat(more), KEEP));
  };

  // One socket per phone; a new phone starts a fresh log.
  useEffect(() => {
    setItems([]); setTicked(new Set()); setOpen(new Set()); setDropped(0); held.current = []; setWaiting(0); setStopped(null); setNote(null);
    if (!serial) { setConn('closed'); return; }
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    // The backoff resets only once a stream proves itself (lines came, or it stayed up 3 s): a socket opens before
    // the server has even started adb logcat, so one that is closed again at once must not restart the count.
    let healthy: ReturnType<typeof setTimeout> | undefined;
    const proven = () => { clearTimeout(healthy); healthy = undefined; tries = 0; };
    // A reconnect replays the server's last 300 lines (and a restarted stream its crashes): skip what is already shown.
    let lastKey = '';
    let replay = false;
    const crashes = new Set<string>();
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${location.host}/ws/logcat?serial=${encodeURIComponent(serial)}`);
      wsRef.current = ws;
      setConn('connecting');
      ws.onopen = () => { clearTimeout(healthy); healthy = setTimeout(proven, 3000); setStopped(null); setConn('open'); replay = !!lastKey; if (pkgRef.current) ws.send(JSON.stringify({ t: 'package', package: pkgRef.current })); };
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        let m: InMsg;
        try { m = JSON.parse(ev.data) as InMsg; } catch { return; }
        if (m.t === 'lines' && Array.isArray(m.lines)) {
          proven();
          const fresh = replay ? skipReplayed(m.lines, lastKey) : m.lines;
          replay = false;
          if (!fresh.length) return;
          lastKey = lineKey(fresh[fresh.length - 1]);
          learnPids(startedPids(fresh, pkgRef.current));
          add(fresh.map((line) => ({ n: seq.current++, line })));
        } else if (m.t === 'crash' && m.crash) {
          // The crashed process's own lines stay in view with an app picked, even if pidof never saw it.
          const pid = String(m.crash.pid ?? '');
          if (pkgRef.current && m.crash.package === pkgRef.current && /^\d{1,9}$/.test(pid)) learnPids([pid]);
          const k = crashKey(m.crash);
          if (crashes.has(k)) return;
          crashes.add(k);
          add([{ n: seq.current++, crash: m.crash }]);
        }
        else if (m.t === 'dropped') setDropped((d) => d + (Number(m.n) || 0));
        else if (m.t === 'pids' && m.package === pkgRef.current && Array.isArray(m.pids)) {
          // Every process the app has had while watched: lines from a process that crashed stay in view.
          setPids((cur) => (m.pids.every((p) => cur.has(String(p))) ? cur : new Set([...cur, ...m.pids.map(String)])));
          setPidsHeard(true);
        }
      };
      ws.onclose = (ev) => {
        clearTimeout(healthy);
        if (closed) return;
        setConn('closed');
        if (ev.code >= 4000) {
          // logcat ended (a Wi-Fi blip) or failed to start: try again, slower each time, while the phone is listed.
          // Others (4404: not connected) wait for the phone list to change, or Reconnect.
          const again = RETRY_CODES.has(ev.code);
          setStopped({ serial, text: ev.reason || 'The log stopped.', retrying: again });
          if (again) retry = setTimeout(() => { if (!closed) connect(); }, retryDelay(tries++));
          return;
        }
        retry = setTimeout(() => { if (!closed) connect(); }, 1500);
      };
    };
    kick.current = () => {
      if (closed) return;
      clearTimeout(retry); clearTimeout(healthy); tries = 0;
      const old = wsRef.current;
      if (old) { old.onclose = null; old.close(); }
      connect();
    };
    connect();
    return () => { closed = true; kick.current = null; clearTimeout(retry); clearTimeout(healthy); wsRef.current?.close(); wsRef.current = null; };
  }, [serial]);

  // "Not connected" (4404) waits for the phone list to change: then try this phone again (a different phone, or none,
  // goes through the effect above instead).
  const androidSnap = useApp((a) => a.android);
  useEffect(() => { if (stopped && !stopped.retrying && stopped.serial === serial) kick.current?.(); }, [androidSnap]);

  // The app to watch: the server reports its process ids every 2 s while one is set. What the log already shows about
  // it counts too (on the same phone), since a process that crashed is no longer there for pidof to find.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const pidsFor = useRef(serial);
  useEffect(() => {
    const same = pidsFor.current === serial;
    pidsFor.current = serial;
    setPids(new Set(same && pkg ? knownPids(itemsRef.current, pkg) : [])); setPidsHeard(false);
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'package', package: pkg }));
  }, [pkg, serial]);

  const resume = () => { setPaused(false); pausedRef.current = false; const h = held.current; held.current = []; setWaiting(0); if (h.length) setItems((cur) => capItems(cur.concat(h), KEEP)); };

  // Ticked or opened rows that the 20,000 cap dropped: forget them, and say so if they were ticked.
  const first = items[0]?.n;
  useEffect(() => {
    if (first === undefined) return;
    setOpen((o) => ([...o].some((n) => n < first) ? new Set([...o].filter((n) => n >= first)) : o));
    const lost = [...ticked].filter((n) => n < first).length;
    if (!lost) return;
    setTicked(new Set([...ticked].filter((n) => n >= first)));
    setNote({ intent: 'warning', text: `${lost === 1 ? 'A ticked line' : `${lost} ticked lines`} went past the last ${KEEP.toLocaleString()} and ${lost === 1 ? 'was' : 'were'} unticked.` });
  }, [first]);
  const tickedLive = useMemo(() => items.filter((it) => ticked.has(it.n)), [items, ticked]);

  const shown = useMemo(() => filterItems(items, { pkg, pids, minLevel, crashesOnly, search }), [items, pkg, pids, minLevel, crashesOnly, search]);
  const offsets = useMemo(() => rowOffsets(shown, (it) => open.has(it.n)), [shown, open]);
  const total = offsets[offsets.length - 1] ?? 0;

  // Virtualised list; follows new lines unless the owner scrolled up (like the Conversation window).
  const listRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [view, setView] = useState({ top: 0, height: 600 });
  const measure = () => { const el = listRef.current; if (el) setView({ top: el.scrollTop, height: el.clientHeight || 600 }); };
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // The row at the top of the view and how far into it: kept in place while the owner has scrolled up, when rows above it
  // go (the 20,000 cap drops the oldest) or change height.
  const anchor = useRef<{ n: number; delta: number } | null>(null);
  const remember = (top: number) => {
    if (!shown.length) { anchor.current = null; return; }
    let lo = 0, hi = shown.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (offsets[mid] <= top) lo = mid; else hi = mid - 1; }
    anchor.current = { n: shown[lo].n, delta: top - offsets[lo] };
  };
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (stick.current) el.scrollTop = el.scrollHeight;
    else if (anchor.current && shown.length) {
      // `n` only grows down the list: the anchor row, or the first one after it (0 when it was dropped).
      const a = anchor.current;
      let lo = 0, hi = shown.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (shown[mid].n < a.n) lo = mid + 1; else hi = mid; }
      if (lo < shown.length) {
        const want = offsets[lo] + (shown[lo].n === a.n ? a.delta : 0);
        if (Math.abs(el.scrollTop - want) >= 1) el.scrollTop = want;
      }
    }
    remember(el.scrollTop);
    measure();
  }, [offsets]);
  const [start, end] = visibleRange(offsets, view.top, view.height);

  const model = dev ? deviceName(dev) : '';
  const send = async (lines: Array<LogLine | string>, onDone?: () => void, app = pkg) => {
    setNote(null);
    try {
      const where = await putInMessageBox(session, logcatMessage(lines, { model, pkg: app }));
      setNote({ intent: 'success', text: where === 'terminal' ? "Typed into Claude's input line in the terminal (not sent). Press Enter there to send." : where === 'other-tab' ? "In this session's message box: switch to its tab and press Send." : 'In the message box. Add a note and press Send.' });
      onDone?.();
      setTimeout(() => setNote(null), 6000);
    } catch (e) { setNote({ intent: 'error', text: (e as Error).message }); }
  };
  const sendTicked = () => {
    if (!tickedLive.length) return;
    const lines = tickedLive.flatMap((it) => (it.crash ? it.crash.lines : [it.line]));
    void send(lines, () => setTicked(new Set()));
  };
  const toggle = (set: Set<number>, n: number) => { const x = new Set(set); if (x.has(n)) x.delete(n); else x.add(n); return x; };

  const lineCount = items.reduce((k, it) => k + (it.line ? 1 : 0), 0);
  const crashCount = items.length - lineCount;
  return (
    <div className={s.wrap} data-testid="logcat-view">
      <div className={s.bar}>
        {ready.length > 1 && (
          <Dropdown size="small" aria-label="Phone" value={dev ? `${deviceName(dev)} · ${dev.serial}` : ''} selectedOptions={[serial]} onOptionSelect={(_, d) => d.optionValue && setPicked(session.id, d.optionValue)} style={{ minWidth: 160 }}>
            {ready.map((d) => <Option key={d.serial} value={d.serial} text={`${deviceName(d)} · ${d.serial}`}>{`${deviceName(d)} · ${d.serial}`}</Option>)}
          </Dropdown>
        )}
        <Dropdown size="small" aria-label="App" value={pkg || 'All apps'} selectedOptions={[pkg]} onOptionSelect={(_, d) => setPkg(session.id, d.optionValue ?? '')} style={{ minWidth: 150 }}>
          <Option value="" text="All apps">All apps</Option>
          {pkg && <Option value={pkg} text={pkg}>{pkg}</Option>}
        </Dropdown>
        <Dropdown size="small" aria-label="Minimum level" value={`${LEVEL_NAME[minLevel]} and up`} selectedOptions={[minLevel]} onOptionSelect={(_, d) => d.optionValue && setMinLevel(d.optionValue as Level)} style={{ minWidth: 130 }}>
          {LEVELS.slice(0, 6).map((l) => <Option key={l} value={l} text={`${LEVEL_NAME[l]} and up`}>{`${LEVEL_NAME[l]} and up`}</Option>)}
        </Dropdown>
        <Checkbox label="Crashes only" checked={crashesOnly} onChange={(_, d) => setCrashesOnly(!!d.checked)} />
        <Input size="small" aria-label="Search the log" placeholder="Search" contentBefore={<Search16Regular />} value={search} onChange={(_, d) => setSearch(d.value)} style={{ minWidth: 140, flex: '0 1 220px' }} />
        <Button size="small" icon={paused ? <Play20Regular /> : <Pause20Regular />} onClick={() => (paused ? resume() : setPaused(true))} data-testid="logcat-pause">
          {paused ? `Resume${waiting ? ` (${waiting.toLocaleString()} new)` : ''}` : 'Pause'}
        </Button>
        <Button size="small" icon={<Delete20Regular />} onClick={() => { setItems([]); setTicked(new Set()); setOpen(new Set()); held.current = []; setWaiting(0); setDropped(0); }}>Clear</Button>
        <Text size={200} className={s.muted} data-testid="logcat-count">
          {shown.length === items.length ? `${lineCount.toLocaleString()} lines` : `${shown.length.toLocaleString()} of ${items.length.toLocaleString()} shown`}
          {crashCount ? ` · ${crashCount} crash${crashCount === 1 ? '' : 'es'}` : ''}{dropped ? ` · ${dropped.toLocaleString()} skipped (too fast)` : ''}
        </Text>
        <span style={{ flex: 1 }} />
        {tickedLive.length > 0 && <Button size="small" appearance="subtle" onClick={() => setTicked(new Set())}>Untick</Button>}
        <Button size="small" appearance="primary" icon={<Send20Filled />} disabled={!tickedLive.length} onClick={sendTicked} data-testid="logcat-send"
          style={tickedLive.length ? { background: 'linear-gradient(135deg,#f97316,#db2777)', border: 'none' } : undefined}>
          {tickedLive.length ? `Send ${tickedLive.length} to Claude` : 'Tick lines to send'}
        </Button>
      </div>
      <div>
        {note && <MessageBar intent={note.intent}><MessageBarBody>{note.text}</MessageBarBody></MessageBar>}
        {dev && stopped && (
          <MessageBar intent="error" data-testid="logcat-stopped">
            <MessageBarBody>{stopped.text}{stopped.retrying ? ' Trying again…' : ''}</MessageBarBody>
            <MessageBarActions><Button size="small" onClick={() => kick.current?.()} data-testid="logcat-reconnect">Reconnect</Button></MessageBarActions>
          </MessageBar>
        )}
        {!dev && <MessageBar intent="info"><MessageBarBody>{devices.length ? 'The phone is not ready yet (see the Phone window).' : 'No phone connected. Pair one in the Phone window.'}</MessageBarBody></MessageBar>}
        {dev && conn === 'connecting' && <MessageBar intent="info"><MessageBarBody>Connecting to the phone's log…</MessageBarBody></MessageBar>}
        {pkg && dev && pidsHeard && pids.size === 0 && !crashesOnly && <MessageBar intent="warning"><MessageBarBody>{pkg} isn't running on the phone, so it has no lines yet.</MessageBarBody></MessageBar>}
      </div>
      <div ref={listRef} className={s.list} data-testid="logcat-list"
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; remember(el.scrollTop); measure(); }}>
        <div style={{ height: total, position: 'relative', minWidth: '100%', width: 'max-content' }}>
          {shown.slice(start, end).map((it, k) => {
            const top = offsets[start + k];
            if (it.crash) return <CrashBlock key={it.n} crash={it.crash} top={top} open={open.has(it.n)} ticked={ticked.has(it.n)}
              onOpen={() => setOpen((o) => toggle(o, it.n))} onTick={() => setTicked((t) => toggle(t, it.n))} onSend={() => void send(it.crash!.lines, undefined, it.crash!.package || pkg)} />;
            const l = it.line;
            return (
              <div key={it.n} className={s.line} style={{ top, height: ROW_H, color: COLOR[levelColor(l.level)] }} data-testid="logcat-line">
                <input type="checkbox" className={s.tick} checked={ticked.has(it.n)} onChange={() => setTicked((t) => toggle(t, it.n))} aria-label="Tick this line" />
                <span className={s.muted}>{l.ts}</span>
                <span style={{ fontWeight: l.level === 'E' || l.level === 'F' || l.level === 'A' ? 700 : undefined }}>{l.level}</span>
                <span style={{ fontWeight: 600 }}>{l.tag}</span>
                <span>{l.msg}</span>
              </div>
            );
          })}
        </div>
        {dev && items.length === 0 && <Text className={s.muted} style={{ position: 'absolute', top: 12, left: 12 }}>{paused ? 'Paused.' : 'Waiting for log lines…'}</Text>}
      </div>
    </div>
  );
}

function CrashBlock({ crash, top, open, ticked, onOpen, onTick, onSend }: { crash: Crash; top: number; open: boolean; ticked: boolean; onOpen: () => void; onTick: () => void; onSend: () => void }) {
  const s = useStyles();
  // The headline: the first exception (or "ANR in …") line of the block.
  const hit = crash.lines.find((l) => /Exception|Error|ANR in/.test(typeof l === 'string' ? l : l.msg)) ?? crash.lines[0];
  const msg = hit === undefined ? '' : typeof hit === 'string' ? hit : hit.msg;
  return (
    <div className={s.crash} style={{ top, height: CRASH_H + (open ? crash.lines.length * CRASH_LINE_H + CRASH_ACTIONS_H : 0) - 2 }} data-testid="logcat-crash">
      <div className={s.crashHead} onClick={onOpen} role="button" aria-expanded={open}>
        <input type="checkbox" className={s.tick} style={{ marginLeft: 0 }} checked={ticked} onClick={(e) => e.stopPropagation()} onChange={onTick} aria-label="Tick this crash" />
        {open ? <ChevronDown12Regular /> : <ChevronRight12Regular />}
        <span>{crash.kind === 'anr' ? 'ANR (app not responding)' : 'Crash'} · {crash.package || 'unknown app'} · {crash.ts}</span>
        <span style={{ fontWeight: 400, overflow: 'hidden', textOverflow: 'ellipsis' }}>{msg}</span>
      </div>
      {open && <>
        <div className={s.crashLines} style={{ height: crash.lines.length * CRASH_LINE_H + SCROLLBAR_H }} data-testid="crash-lines">
          {crash.lines.map((l, i) => <div key={i} className={s.crashLine} style={{ width: 'max-content', minWidth: '100%', boxSizing: 'border-box' }}>{lineText(l)}</div>)}
        </div>
        <div className={s.crashActions}>
          <Button size="small" appearance="primary" icon={<Send20Filled />} onClick={onSend} data-testid="crash-send" style={{ background: 'linear-gradient(135deg,#f97316,#db2777)', border: 'none' }}>Send to Claude</Button>
          <Text size={200} className={s.muted}>{crash.lines.length} lines</Text>
        </div>
      </>}
    </div>
  );
}
