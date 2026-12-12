import { useEffect, useRef, useState } from 'react';
import { Button, Input, Text, Tooltip, MessageBar, MessageBarBody, Switch, tokens, Menu, MenuTrigger, MenuPopover, MenuList, MenuItemRadio, MenuItem, MenuDivider, Popover, PopoverTrigger, PopoverSurface, Spinner, Textarea, Dialog, DialogSurface, DialogBody, DialogTitle, DialogContent, DialogActions, Checkbox } from '@fluentui/react-components';
import { CursorClick20Regular, Pen20Regular, Send20Filled, Whiteboard20Regular, ArrowLeft20Regular, ArrowRight20Regular, ArrowClockwise20Regular, Camera20Filled, Globe20Regular, Desktop20Regular, ChevronDown12Regular, DocumentOnePage20Regular, Search16Regular, Edit16Regular, Delete16Regular, Add16Regular, SplitVertical20Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import type { SessionView } from '../../lib/types';
import ToBoardDialog from './ToBoardDialog';
import { setPasteTarget, onScreen } from '../../lib/clipboard';
import { insertIntoMessageBox } from './messageBox';
import MarkupEditor from './markup/MarkupEditor';
import PageMarkup from './markup/PageMarkup';
import { hasSavedMarkup, markupKey } from './markup/markupStore';
import { pictureSaved } from './markup/pictures';
import PickLayer, { pickLabel, PICK_COLOR, type Pick } from './PickLayer';
import { useBrowserRequest, useBrowserPicks, NO_PICKS, pickMarks, pickWaitState, sameAddress, PICK_WAIT_MS, type WinPicks } from '../browserRequests';
import { useApp } from '../../store/app';
import { visibleGroups, type PageLink, type SiteGroup } from './siteGroups';
import BeforeAfter from './BeforeAfter';
import { useCompares, NO_COMPARE, clock, notYetMarks, type CompareSummary, type WinCompare } from './beforeAfter';
import { BOX, BOX_CAP } from '../../lib/box';
import { Slot } from '../../features/Slot';

/**
 * Browser window: a real Chromium running on this server (server/src/services/browser.ts), drawn here frame by frame.
 * Mouse, wheel and keyboard go back to it. "Send to Claude" saves a full-quality PNG of the tab in the project and
 * puts its path in the message box, the same way a dropped file does.
 */
interface OurServer { name: string; hosts: string[]; project?: string; url?: string; production: boolean }

/** The servers that count as "our sites" (besides this server): found from SSH config + project notes, editable here. */
function OurServersDialog({ onClose }: { onClose: () => void }) {
  const [list, setList] = useState<OurServer[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { void api<{ servers: OurServer[] }>('/api/our-servers').then((r) => setList(r.servers)).catch((e) => setErr((e as Error).message)); }, []);
  const set = (i: number, patch: Partial<OurServer>) => setList((l) => l && l.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const save = async () => { try { await api('/api/our-servers', { method: 'PUT', body: { servers: list } }); onClose(); } catch (e) { setErr((e as Error).message); } };
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface style={{ maxWidth: 1100 }}>
        <DialogBody>
          <DialogTitle>Our servers</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 8 }}>
            <Text>With "Our sites" on, the Browser opens {BOX} and these servers only. Production servers show a red banner.</Text>
            {err && <Text style={{ color: tokens.colorPaletteRedForeground1 }}>{err}</Text>}
            {!list && !err && <Spinner size="tiny" />}
            {list?.map((x, i) => (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: '140px 1fr 130px 1fr auto auto', gap: 6, alignItems: 'center' }}>
                <Input size="small" aria-label="Name" value={x.name} onChange={(_, d) => set(i, { name: d.value })} />
                <Input size="small" aria-label="Host names and addresses" value={x.hosts.join(', ')} onChange={(_, d) => set(i, { hosts: d.value.split(/[\s,]+/).filter(Boolean) })} />
                <Input size="small" aria-label="Project" placeholder="project" value={x.project ?? ''} onChange={(_, d) => set(i, { project: d.value || undefined })} />
                <Input size="small" aria-label="Web address" placeholder="https://…" value={x.url ?? ''} onChange={(_, d) => set(i, { url: d.value || undefined })} />
                <Checkbox label="Production" checked={x.production} onChange={(_, d) => set(i, { production: !!d.checked })} />
                <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label="Remove" onClick={() => setList((l) => l && l.filter((_, j) => j !== i))} />
              </div>
            ))}
            <div style={{ display: 'flex', gap: 8 }}>
              <Button size="small" icon={<Add16Regular />} onClick={() => setList((l) => [...(l ?? []), { name: '', hosts: [], production: false }])}>Add a server</Button>
              <Button size="small" onClick={() => void api<{ servers: OurServer[]; added: number }>('/api/our-servers/rediscover', { body: {} }).then((r) => setList((l) => [...(l ?? []), ...r.servers.filter((x) => !(l ?? []).some((y) => y.name === x.name))])).catch((e) => setErr((e as Error).message))}>Look for more (SSH config, project notes)</Button>
            </div>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Cancel</Button>
            <Button appearance="primary" disabled={!list} onClick={() => void save()}>Save</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/**
 * What /api/local/pages answers. `project` is null for a session whose folder isn't a project (a folder session, e.g.
 * in ~): its project lists are empty then.
 */
interface ProjectPagesData { project: string | null; servers: PageLink[]; sites: PageLink[]; pages: PageLink[]; remote: PageLink[] }

/** One row of a page list: its name and its address. A click (or Enter) opens it. */
function PageRow({ link, onOpen }: { link: PageLink; onOpen: (url: string) => void }) {
  return (
    <div role="button" tabIndex={0} title={link.detail} onClick={() => onOpen(link.url)} onKeyDown={(e) => { if (e.key === 'Enter') onOpen(link.url); }}
      style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 1fr) minmax(200px, 1.4fr)', gap: 10, padding: '5px 8px', borderRadius: 6, cursor: 'pointer' }}
      className="cw-pagerow">
      <Text weight="semibold" truncate wrap={false}>{link.title}</Text><Text truncate wrap={false} style={{ color: tokens.colorNeutralForeground3, fontFamily: tokens.fontFamilyMonospace, fontSize: 12 }}>{link.url}</Text>
    </div>
  );
}

/** The site list's groups (siteGroups.ts visibleGroups), each under its project's name with a count, then its rows. */
function SiteGroupList({ shown, onOpen }: { shown: ReturnType<typeof visibleGroups>; onOpen: (url: string) => void }) {
  return (
    <>
      {shown.map(({ g, rows }) => (
        <div key={g.key} data-testid="site-group" data-group={g.kind} data-project={g.project?.name ?? ''}>
          <Text size={300} weight="semibold" title={g.project?.path} style={{ display: 'block', padding: '8px 8px 2px', color: tokens.colorBrandForeground1 }}>
            {g.title}{g.own ? ' (this project)' : ''} <span style={{ fontWeight: 400, color: tokens.colorNeutralForeground3 }}>({rows.length})</span>
          </Text>
          {rows.map((l, i) => <PageRow key={`${g.key}#${i}`} link={l} onOpen={onOpen} />)}
        </div>
      ))}
    </>
  );
}

/**
 * The empty Browser window's list: every site Apache serves on this server that this window can open, and the web pages
 * on its ports, grouped by project (this session's project first, then A to Z, then "Not in a project" and "Other web
 * pages on this server"; GET /api/local/sites). Read afresh each time the window is empty; the filter works as in
 * Project pages.
 */
function EmptySites({ session, onOpen }: { session: SessionView; onOpen: (url: string) => void }) {
  const [groups, setGroups] = useState<SiteGroup[] | null>(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    let live = true;
    api<{ groups: SiteGroup[] }>(`/api/local/sites?session=${encodeURIComponent(session.id)}`)
      .then((r) => { if (live) setGroups(r.groups ?? []); })
      .catch((e) => { if (live) setErr((e as Error).message); });
    return () => { live = false; };
  }, [session.id]);
  const needle = q.trim().toLowerCase();
  const shown = visibleGroups(groups ?? [], needle);
  const note = { display: 'block', padding: '4px 8px', color: tokens.colorNeutralForeground3 } as const;
  return (
    <div data-testid="browser-sites" style={{ display: 'grid', gridTemplateRows: 'auto minmax(0, 1fr)', gap: 4, minHeight: 0, textAlign: 'left' }}>
      <Input size="small" contentBefore={<Search16Regular />} placeholder="Filter sites…" aria-label="Filter sites" value={q} onChange={(_, d) => setQ(d.value)} data-testid="browser-sites-filter" />
      <div style={{ overflow: 'auto', minHeight: 0 }}>
        {err && <Text style={{ ...note, color: tokens.colorPaletteRedForeground1 }}>{err}</Text>}
        {!groups && !err && <Spinner size="tiny" label={`Looking at what ${BOX} serves…`} />}
        {groups && <SiteGroupList shown={shown} onOpen={onOpen} />}
        {groups && shown.length === 0 && <Text size={200} style={note}>{needle ? `Nothing matches "${q.trim()}".` : `${BOX_CAP} serves no sites this window can open right now.`}</Text>}
      </div>
    </div>
  );
}

/**
 * "Project pages": what this session's project serves (dev servers, Apache sites, page files), then every other site
 * Apache serves on this server and the web pages on its ports, grouped by project (A to Z, then "Not in a project" and
 * "Other web pages on this server"). Both are read afresh every time the menu opens. A folder session gets only the
 * groups. The filter works across everything; a group with no match hides (a project's name matches all its rows).
 */
function ProjectPages({ session, onOpen }: { session: SessionView; onOpen: (url: string) => void }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<ProjectPagesData | null>(null);
  const [groups, setGroups] = useState<SiteGroup[] | null>(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const load = () => {
    setErr('');
    const s = encodeURIComponent(session.id);
    api<ProjectPagesData>(`/api/local/pages?session=${s}`).then(setData).catch((e) => setErr((e as Error).message));
    api<{ groups: SiteGroup[] }>(`/api/local/sites?session=${s}`).then((r) => setGroups(r.groups ?? [])).catch((e) => setErr((e as Error).message));
  };
  const needle = q.trim().toLowerCase();
  const f = (l: PageLink) => !needle || (l.title + ' ' + l.url).toLowerCase().includes(needle);
  const pick = (url: string) => { setOpen(false); onOpen(url); };
  const row = (l: PageLink, key: string) => <PageRow key={key} link={l} onOpen={pick} />;
  const head = (t: string, n: number) => <Text size={200} weight="semibold" style={{ display: 'block', padding: '8px 8px 2px', color: tokens.colorBrandForeground1, textTransform: 'uppercase', letterSpacing: '.04em' }}>{t} ({n})</Text>;
  // This session's project is listed above already: its group keeps only what isn't there.
  const above = new Set(data?.project ? [...data.remote, ...data.servers, ...data.sites, ...data.pages].map((l) => l.url) : []);
  const shown = visibleGroups(groups ?? [], needle, above);
  return (
    <Popover open={open} onOpenChange={(_, d) => { setOpen(d.open); if (d.open) { setQ(''); load(); } }} positioning="below-start">
      <PopoverTrigger disableButtonEnhancement>
        <Button size="small" icon={<DocumentOnePage20Regular style={{ color: '#16a34a' }} />}>Project pages <ChevronDown12Regular /></Button>
      </PopoverTrigger>
      <PopoverSurface style={{ width: 760, maxWidth: 'calc(90vw / var(--cw-scale, 1))', padding: 8 }}>
        <Input size="small" autoFocus contentBefore={<Search16Regular />} placeholder="Filter pages…" value={q} onChange={(_, d) => setQ(d.value)} style={{ width: '100%' }} />
        <div style={{ maxHeight: 520, overflow: 'auto', marginTop: 4 }}>
          {err && <Text style={{ color: tokens.colorPaletteRedForeground1, padding: 8, display: 'block' }}>{err}</Text>}
          {!data && !err && <Spinner size="tiny" label={`Looking at what ${BOX} serves…`} />}
          {data && (data.project ? (
            <div data-testid="pages-own" data-project={data.project}>
              <Text size={200} style={{ display: 'block', padding: '4px 8px', color: tokens.colorNeutralForeground3 }}>Project folder: {data.project}</Text>
              {data.remote.length > 0 && <>{head('Our servers for this project', data.remote.length)}{data.remote.filter(f).map((l, i) => row(l, 'r' + i))}</>}
              {head('Dev servers running from this project', data.servers.length)}
              {data.servers.filter(f).map((l, i) => row(l, 's' + i))}
              {data.servers.length === 0 && <Text size={200} style={{ padding: '2px 8px', display: 'block', color: tokens.colorNeutralForeground3 }}>None running right now.</Text>}
              {head('Apache sites serving this project', data.sites.length)}
              {data.sites.filter(f).map((l, i) => row(l, 'a' + i))}
              {head('Pages in this project', data.pages.length)}
              {data.pages.filter(f).map((l, i) => row(l, 'p' + i))}
            </div>
          ) : (
            // A folder session (its folder isn't a project): no project lists, only what this server serves.
            <Text size={200} data-testid="pages-not-a-project" style={{ display: 'block', padding: '4px 8px', color: tokens.colorNeutralForeground3 }}>
              This session's folder isn't a project, so only what {BOX} serves is listed.
            </Text>
          ))}
          {data && !groups && !err && <Spinner size="tiny" label="Looking at Apache's sites…" />}
          {groups && (
            <div data-testid="site-groups">
              <Text size={200} weight="semibold" style={{ display: 'block', padding: '12px 8px 2px', color: tokens.colorNeutralForeground2, borderTop: data?.project ? `1px solid ${tokens.colorNeutralStroke2}` : undefined, marginTop: data?.project ? 8 : 0 }}>
                {data?.project ? `Everything else on ${BOX}, by project` : `What ${BOX} serves, by project`}
              </Text>
              <SiteGroupList shown={shown} onOpen={pick} />
              {shown.length === 0 && (
                <Text size={200} style={{ display: 'block', padding: '4px 8px', color: tokens.colorNeutralForeground3 }}>
                  {needle ? `Nothing else matches "${q.trim()}".` : `Nothing else is served on ${BOX} right now.`}
                </Text>
              )}
            </div>
          )}
        </div>
      </PopoverSurface>
    </Popover>
  );
}

export default function BrowserView({ session, winId, scale }: { session: SessionView; winId: string; scale: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const css = useRef({ w: 1280, h: 800 }); // the remote page's viewport, CSS px
  const [view, setView] = useState(css.current); // the same, for drawing: outlines re-place when the picture resizes
  const [url, setUrl] = useState('');
  const [typed, setTyped] = useState('');
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [conn, setConn] = useState<'connecting' | 'open' | 'closed'>('connecting');
  // picture: a screenshot just sent to the message box, which the note offers to mark up.
  const [msg, setMsg] = useState<{ intent: 'success' | 'error' | 'info' | 'warning'; text: string; picture?: string } | null>(null);
  const [marking, setMarking] = useState<string | null>(null);
  // Mark up a page (markup/PageMarkup.tsx): drawing on a frozen picture of the page; `wantMarkup` waits for a page the
  // Preview window's Mark up opened here to arrive first.
  const [pageMarkup, setPageMarkup] = useState(false);
  const wantMarkup = useRef<{ at: number; from: string } | null>(null);
  // A markup left half done (a reload, a switch of worksheet, a restart of CodeWorks) opens again where it was left.
  // (A Preview window's Mark up request that arrives meanwhile waits for this check, and is told to close this one first:
  // marks left half done are never thrown away for it.)
  const savedCheck = useRef<Promise<boolean>>(Promise.resolve(false));
  const savedKnown = useRef<boolean | null>(null); // the check's answer, once it has one
  useEffect(() => {
    let off = false;
    savedKnown.current = null;
    savedCheck.current = hasSavedMarkup(markupKey(session.id, winId)).then((has) => { savedKnown.current = has; if (has && !off) setPageMarkup(true); return has; }, () => { savedKnown.current = false; return false; });
    return () => { off = true; };
  }, [session.id, winId]);
  // The address the window showed last, and whether its connection dropped on its own: a tab that comes back blank (the
  // browser restarted with CodeWorks) opens that address again, once.
  // Kept per window for as long as this browser tab lives (sessionStorage), so a reload of CodeWorks' own page while
  // CodeWorks is down still knows which address to open again.
  const lastKey = `cw-browser-last:${session.id}:${winId}`;
  const lastUrl = useRef('');
  if (!lastUrl.current) { try { lastUrl.current = sessionStorage.getItem(lastKey) ?? ''; } catch { /* blocked */ } }
  const dropped = useRef(false);
  // The screenshot marked up somewhere else (its thumbnail under the message box), or removed by a blur there: the note
  // offering to mark it up goes, so its Mark up never opens the old (perhaps deleted) picture. The box says where the
  // marked copy is.
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent<{ sessionId: string; from: string; to: string }>).detail;
      if (d.sessionId === session.id) setMsg((m) => (m?.picture === d.from ? null : m));
    };
    window.addEventListener('cw-picture-replaced', h);
    return () => window.removeEventListener('cw-picture-replaced', h);
  }, [session.id]);
  const [whole, setWhole] = useState(false);
  const [toBoard, setToBoard] = useState(false);
  const [busy, setBusy] = useState(false);
  const reachKey = `cw-browser-reach:${winId}`;
  const [reach, setReach] = useState<'ours' | 'world'>(() => { try { return localStorage.getItem(reachKey) === 'world' ? 'world' : 'ours'; } catch { return 'ours'; } });
  const [production, setProduction] = useState('');
  const [editing2, setEditing2] = useState(false);
  const reachRef = useRef(reach);
  reachRef.current = reach;
  const [gen, setGen] = useState(0); // bump to reconnect
  // Pick (services/pick.ts): pick mode, the picked elements and the one whose note is open, as the server tells them.
  const [picking, setPicking] = useState(false);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [openPick, setOpenPick] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // The owner's notes, the reload waiting for Claude and a message that couldn't be placed outlive this component (it
  // unmounts on a worksheet switch): kept per Browser window in useBrowserPicks.
  const pickKey = `${session.id}:${winId}`;
  const { notes, wait, unsent } = useBrowserPicks((s) => s.wins[pickKey]) ?? NO_PICKS;
  const patchPicks = (p: Partial<WinPicks> | ((cur: WinPicks) => Partial<WinPicks>)) => useBrowserPicks.getState().patch(pickKey, p);
  const setNotes = (f: (cur: Record<string, string>) => Record<string, string>) => patchPicks((c) => ({ notes: f(c.notes) }));
  // Before / after (beforeAfter.ts): this window's comparison and whether its view is open, kept like the picks.
  const cmp = useCompares((s) => s.wins[pickKey]) ?? NO_COMPARE;
  const patchCmp = (p: Partial<WinCompare>) => useCompares.getState().patch(pickKey, p);
  const [shooting, setShooting] = useState<'' | 'before' | 'after'>('');

  const send = (m: unknown) => { const ws = wsRef.current; if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };

  useEffect(() => {
    const cv = canvas.current!;
    const ctx2d = cv.getContext('2d')!;
    let closed = false;
    let decoding = false;
    let pending: ArrayBuffer | null = null;
    const draw = async (buf: ArrayBuffer) => {
      if (decoding) { pending = buf; return; } // keep only the newest frame
      decoding = true;
      try {
        const bmp = await createImageBitmap(new Blob([buf], { type: 'image/jpeg' }));
        if (cv.width !== bmp.width || cv.height !== bmp.height) { cv.width = bmp.width; cv.height = bmp.height; }
        ctx2d.drawImage(bmp, 0, 0);
        bmp.close();
      } catch { /* bad frame */ } finally { decoding = false; }
      if (pending) { const p = pending; pending = null; void draw(p); }
    };
    /** The page viewport that matches this window: CodeWorks's page zoom and the window's text size carry over. */
    const sizeMsg = () => {
      const r = cv.getBoundingClientRect();
      if (r.width < 50 || r.height < 50) return null;
      const zoom = (cv.clientWidth ? r.width / cv.clientWidth : 1) * scale;
      const dpr = Math.round(window.devicePixelRatio * zoom * 100) / 100;
      const w = Math.round((r.width * window.devicePixelRatio) / dpr), h = Math.round((r.height * window.devicePixelRatio) / dpr);
      css.current = { w, h };
      setView((v) => (v.w === w && v.h === h ? v : { w, h }));
      return { t: 'size', w, h, dpr };
    };
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${location.host}/ws/browser?session=${encodeURIComponent(session.id)}&win=${encodeURIComponent(winId)}`);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;
      setConn('connecting');
      let firstNav = dropped.current; // only a connection that follows a drop checks for a blank tab
      dropped.current = false;
      // A new connection may be a new tab (the service restarted, the page closed): no pick state until the server
      // says so, or clicks meant to pick would reach the page. Notes stay; the server's pick list trims them.
      setPicking(false); setPicks([]); setOpenPick(null);
      ws.onopen = () => { setConn('open'); ws.send(JSON.stringify({ t: 'reach', reach: reachRef.current })); const m = sizeMsg(); if (m) ws.send(JSON.stringify(m)); };
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') { void draw(ev.data as ArrayBuffer); return; }
        try {
          const m = JSON.parse(ev.data) as { t: string; url?: string; title?: string; text?: string; level?: string };
          if (m.t === 'nav') {
            const addr = m.url === 'about:blank' || m.url?.startsWith('chrome-error:') ? '' : m.url ?? '';
            if (firstNav) {
              firstNav = false;
              if (!addr && /^https?:\/\//i.test(lastUrl.current)) ws.send(JSON.stringify({ t: 'go', url: lastUrl.current }));
            }
            if (addr) { lastUrl.current = addr; try { sessionStorage.setItem(lastKey, addr); } catch { /* blocked */ } }
            setUrl(addr); setTitle(m.title ?? ''); setProduction((m as { production?: string }).production ?? '');
          }
          if (m.t === 'notice') setMsg({ intent: m.level === 'warning' ? 'warning' : 'error', text: m.text ?? '' });
          if (m.t === 'pickMode') setPicking((m as { on?: boolean }).on === true);
          if (m.t === 'picks') {
            const x = m as unknown as { picks: Pick[]; picked?: string };
            setPicks(x.picks);
            // A new pick starts with an empty note (a new tab numbers its picks from p1 again).
            setNotes((cur) => Object.fromEntries(x.picks.map((p) => [p.id, p.id === x.picked ? '' : cur[p.id] ?? ''])));
            if (x.picked) { setOpenPick(x.picked); patchPicks({ wait: null }); } // picking again: no reload under him
          }
          if (m.t === 'pickRects') {
            const rects = (m as unknown as { rects: Record<string, Pick['rect']> }).rects;
            setPicks((cur) => cur.map((p) => (p.id in rects ? { ...p, rect: rects[p.id] } : p)));
          }
        } catch { /* ignore */ }
      };
      ws.onclose = (ev) => {
        if (closed) return;
        setConn('closed');
        dropped.current = true;
        if (ev.code === 4410 || ev.code === 4500) { setMsg({ intent: 'info', text: ev.reason || 'The browser tab closed.' }); return; }
        setTimeout(() => { if (!closed) connect(); }, 1500);
      };
    };
    connect();
    let last = '';
    const ro = new ResizeObserver(() => {
      const m = sizeMsg();
      if (!m) return;
      const k = `${m.w}x${m.h}@${m.dpr}`;
      if (k !== last) { last = k; send(m); }
    });
    ro.observe(cv);
    return () => { closed = true; ro.disconnect(); wsRef.current?.close(); };
  }, [session.id, winId, scale, gen]);

  /* ---- input ---- */
  const point = (e: { clientX: number; clientY: number }) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * css.current.w, y: ((e.clientY - r.top) / r.height) * css.current.h };
  };
  const mods = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
  const BTN = ['left', 'middle', 'right'];
  const moveRaf = useRef(0);
  useEffect(() => {
    const cv = canvas.current!;
    const wheel = (e: WheelEvent) => { e.preventDefault(); send({ t: 'wheel', ...point(e), dx: e.deltaX, dy: e.deltaY, mods: mods(e) }); };
    cv.addEventListener('wheel', wheel, { passive: false });
    return () => cv.removeEventListener('wheel', wheel);
  }, []);
  const onKey = (e: React.KeyboardEvent, type: 'down' | 'up') => {
    if (picking && e.key === 'Escape') { e.preventDefault(); if (type === 'down') send({ t: 'pick', on: false }); return; }
    if (type === 'down' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
      e.preventDefault();
      void navigator.clipboard.readText().then((text) => text && send({ t: 'text', text })).catch(() => setMsg({ intent: 'error', text: "The browser didn't allow reading the clipboard." }));
      return;
    }
    e.preventDefault();
    const text = e.key === 'Enter' ? '\r' : e.key.length === 1 && !e.ctrlKey && !e.metaKey ? e.key : '';
    send({ t: 'key', type, key: e.key, code: e.code, keyCode: e.keyCode, text, mods: mods(e) });
  };

  const go = (target: string) => { if (target.trim()) { send({ t: 'go', url: target }); setEditing(false); canvas.current?.focus(); } };

  const sendToClaude = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api<{ path: string; url: string; title: string }>('/api/browser/shot', { body: { session: session.id, win: winId, fullPage: whole } });
      const text = `${r.path} (screenshot of ${r.url})`;
      // The Conversation message box (docked or floating, here or on another screen), else Claude's input line in the terminal.
      const inBox = await insertIntoMessageBox(session.id, text);
      if (!inBox && session.tmux) {
        try { await api(`/api/sessions/${encodeURIComponent(session.tmux)}/input`, { body: { text, submit: false } }); }
        catch (e) {
          // The screenshot was saved; only typing its path was refused (e.g. Claude has a question open).
          setMsg({ intent: 'warning', text: `Screenshot saved to ${r.path}, but its path wasn't typed: ${(e as Error).message}` });
          return;
        }
      }
      setMsg({ intent: 'success', text: `Screenshot saved and added to the message box. Type a note and press Send.`, ...(inBox ? { picture: r.path } : {}) });
      // In the message box: a little longer, so there is time to click Mark up (the box's thumbnail has it too).
      if (inBox) setTimeout(() => setMsg((m) => (m?.picture === r.path ? null : m)), 15000);
      else setTimeout(() => setMsg(null), 6000);
    } catch (e) { setMsg({ intent: 'error', text: (e as Error).message }); } finally { setBusy(false); }
  };

  /** Text into the Conversation message box (docked or floating, here or on another screen), else Claude's input line in the terminal; never sent. */
  const toMessageBox = async (text: string) => {
    if (!(await insertIntoMessageBox(session.id, text)) && session.tmux) await api(`/api/sessions/${encodeURIComponent(session.tmux)}/input`, { body: { text, submit: false } });
  };
  /** Mark up's pages into the message box, the same way; it says so when there is no message box to put them in. */
  const markupToBox = async (text: string) => {
    if (await insertIntoMessageBox(session.id, text)) return;
    if (!session.tmux) throw new Error("this worksheet has no Conversation window and the session isn't running in CodeWorks, so there is no message box to put it in");
    await api(`/api/sessions/${encodeURIComponent(session.tmux)}/input`, { body: { text, submit: false } });
  };
  /** The pick message is in the message box: wait for the owner to send it, then for Claude to finish. */
  const placed = (text: string, count: number, ids: string[] = []) => {
    setOpenPick(null);
    // Only now are the picks done: the server keeps them until the message is really in the box.
    if (ids.length) send({ t: 'picksDone', ids });
    // With a before picture (the server took the whole window when the message was made), Claude's finished turn takes
    // the after picture and opens the Before / after view instead of only reloading.
    const compare = !!useCompares.getState().wins[pickKey]?.compare;
    patchPicks({ unsent: null, wait: { after: useApp.getState().events.at(-1)?.id ?? 0, marks: pickMarks(text), at: Date.now(), ...(compare ? { compare } : {}) } });
    setMsg({ intent: 'success', text: `${count === 1 ? 'Your pick is' : `${count} picks are`} in the message box. Read it and press Send; this page reloads when Claude has finished${compare ? ', and the Before / after view shows the change' : ''}.` });
    setTimeout(() => setMsg(null), 8000);
  };
  const sendPicks = async () => {
    setSending(true); setMsg(null);
    try {
      const r = await api<{ text: string; count: number; ids: string[]; compare?: CompareSummary | null }>('/api/browser/pick', { body: { session: session.id, win: winId, picks: picks.map((p) => ({ id: p.id, note: notes[p.id] ?? '' })) } });
      if (r.compare) patchCmp({ compare: r.compare, open: false }); // the whole window as it is now: the before picture
      try { await toMessageBox(r.text); }
      catch (e) {
        // Only typing the message was refused (e.g. Claude has a question open); the picks stay on the page. Keep the
        // message here to try again or copy; the clipboard is a bonus.
        const copied = await navigator.clipboard.writeText(r.text).then(() => true, () => false);
        patchPicks({ unsent: { text: r.text, count: r.count, why: (e as Error).message, copied, ids: r.ids } });
        return;
      }
      placed(r.text, r.count, r.ids);
    } catch (e) { setMsg({ intent: 'error', text: (e as Error).message }); } finally { setSending(false); }
  };
  const retryUnsent = async () => {
    if (!unsent) return;
    setSending(true);
    try { await toMessageBox(unsent.text); placed(unsent.text, unsent.count, unsent.ids ?? []); }
    catch (e) { patchPicks((c) => ({ unsent: c.unsent && { ...c.unsent, why: (e as Error).message } })); }
    finally { setSending(false); }
  };
  const copyUnsent = async () => {
    if (!unsent) return;
    const copied = await navigator.clipboard.writeText(unsent.text).then(() => true, () => false);
    patchPicks((c) => ({ unsent: c.unsent && { ...c.unsent, copied } }));
    if (!copied) setMsg({ intent: 'error', text: "The browser didn't allow the copy: select the text below and copy it." });
  };

  /* ---- Before / after (beforeAfter.ts) ---- */
  /** Snap before: a picture of the page now; Claude's next turn (whatever the owner asks) ends in the Before / after view. */
  const snapBefore = async () => {
    setShooting('before'); setMsg(null);
    try {
      const r = await api<{ compare: CompareSummary }>('/api/compare/before', { body: { session: session.id, win: winId, kind: 'browser' } });
      patchCmp({ compare: r.compare, open: false });
      patchPicks({ wait: { after: useApp.getState().events.at(-1)?.id ?? 0, marks: [], at: Date.now(), any: true, compare: true } });
      setMsg({ intent: 'success', text: 'Before picture taken. Now ask Claude for the change: when Claude\'s turn ends, this page reloads and the Before / after view shows both.' });
      setTimeout(() => setMsg(null), 8000);
    } catch (e) { setMsg({ intent: 'error', text: (e as Error).message }); } finally { setShooting(''); }
  };
  /** The after picture (the server reloads the page first), then the view. `afterTurn`: Claude's turn just ended. */
  const takeAfter = async (afterTurn = false) => {
    setShooting('after'); setMsg(null);
    try {
      const r = await api<{ compare: CompareSummary }>('/api/compare/after', { body: { session: session.id, win: winId } });
      patchCmp({ compare: r.compare, open: true });
      if (afterTurn) { setMsg({ intent: 'info', text: 'Claude finished: the page was reloaded and photographed again, so you can compare it with how it looked before.' }); setTimeout(() => setMsg(null), 6000); }
    } catch (e) {
      setMsg({ intent: 'error', text: `The after picture couldn't be taken: ${(e as Error).message}` });
      if (afterTurn) send({ t: 'reload' }); // still show him the change
    } finally { setShooting(''); }
  };
  /** Looks right, or Discard: the comparison ends (its pictures stay in the uploads folder). A pick's reload still happens. */
  const endCompare = () => {
    void api('/api/compare/clear', { body: { session: session.id, win: winId } }).catch(() => undefined);
    patchCmp({ compare: null, open: false });
    patchPicks((c) => ({ wait: c.wait && (c.wait.any ? null : { ...c.wait, compare: false }) }));
  };
  /** Not yet: the owner's note and both pictures into the message box; Claude's next turn on it ends in a fresh comparison. */
  const notYet = async (text: string) => {
    const c = useCompares.getState().wins[pickKey]?.compare;
    await toMessageBox(text);
    patchCmp({ open: false });
    if (c?.after) patchPicks({ wait: { after: useApp.getState().events.at(-1)?.id ?? 0, marks: notYetMarks({ before: c.before, after: c.after }), at: Date.now(), compare: true } });
    setMsg({ intent: 'success', text: 'Your note and both pictures are in the message box. Press Send there; when Claude has finished, this page reloads and is compared again.' });
    setTimeout(() => setMsg(null), 8000);
  };
  // The comparison the server keeps for this window (a Pick's, after a worksheet switch or a reload of CodeWorks); one
  // the server no longer has (it restarted) goes here too.
  useEffect(() => {
    let live = true;
    api<{ compare?: CompareSummary | null }>(`/api/compare?session=${encodeURIComponent(session.id)}&win=${encodeURIComponent(winId)}`)
      .then((r) => { if (live) useCompares.getState().patch(pickKey, (c) => (r?.compare ? { compare: r.compare, open: c.open && !!r.compare.after } : { compare: null, open: false })); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [pickKey]);

  // After picks went to Claude: once the owner has sent them (a prompt carrying them) and Claude's turn ends (stop), reload
  // the page. A failed turn ends the wait; so does half an hour without that prompt (he didn't send them).
  const waitState = useApp((a) => (wait ? pickWaitState(a.events, session.id, wait) : null));
  useEffect(() => {
    if (waitState === 'reload') {
      if (conn !== 'open') return; // back on this worksheet: reload once the page is connected again
      patchPicks({ wait: null });
      // A before picture is waiting: the server reloads the page, photographs it again and the view compares the two.
      if (wait?.compare && useCompares.getState().wins[pickKey]?.compare) { void takeAfter(true); return; }
      send({ t: 'reload' });
      setMsg({ intent: 'info', text: 'Claude finished: the page was reloaded so you can see the change.' });
      setTimeout(() => setMsg(null), 6000);
    } else if (waitState === 'cancel') patchPicks({ wait: null });
    else if (waitState === 'waiting' && wait) {
      const t = setTimeout(() => patchPicks((c) => (c.wait === wait ? { wait: null } : {})), Math.max(0, wait.at + PICK_WAIT_MS - Date.now()));
      return () => clearTimeout(t);
    }
  }, [waitState, wait, conn]);

  // The Preview window's Pick button: open its page here with Pick on.
  // Exactly one Browser window takes it: the first to claim it (take() reads the store, not this render's copy).
  const req = useBrowserRequest((r) => r.req);
  useEffect(() => {
    if (!req || req.sessionId !== session.id || conn !== 'open' || !useBrowserRequest.getState().take(req.seq)) return;
    const handle = (left: boolean) => {
      // Mark up is open on this window (or was left half done and is opening): the page under it stays, so the picture being
      // marked still shows what it is of. (The request is used up here rather than left waiting: a request left waiting would
      // open its page by surprise the next time this window shows.)
      if (pageMarkup || left) { setMsg({ intent: 'info', text: 'Mark up is open in this window: close it first, then press Pick or Mark up in the Preview window again.' }); return; }
      // Mark up of the page this window already shows: no reload, the picture is taken of it as it is.
      if (req.markup && url && sameAddress(url, req.url)) { setPageMarkup(true); return; }
      send({ t: 'go', url: req.url });
      if (req.pick) send({ t: 'pick', on: true });
      if (req.markup) wantMarkup.current = { at: Date.now(), from: url };
    };
    if (savedKnown.current !== null) handle(savedKnown.current); else void savedCheck.current.then(handle);
  }, [req, conn, session.id]);
  // The page the Preview window's Mark up asked for has arrived: mark it up (the server waits for it to finish loading).
  // Every change of address in the meantime (a redirect on load, a hash change) starts the wait again, so Mark up opens
  // on the page it ends up on.
  useEffect(() => {
    const w = wantMarkup.current;
    if (!w || !url || url === w.from || conn !== 'open') return; // still the page shown before
    if (Date.now() - w.at > 30_000) { wantMarkup.current = null; return; } // a page that never came (refused) doesn't start it later
    const t = setTimeout(() => { if (wantMarkup.current === w) { wantMarkup.current = null; setPageMarkup(true); } }, 800);
    return () => clearTimeout(t);
  }, [url, conn]);

  return (
    <div style={{ display: 'grid', gridTemplateRows: 'auto auto 1fr', height: '100%', minHeight: 0, background: tokens.colorNeutralBackground1 }} data-testid="browser-view">
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center', padding: '4px 6px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` }}>
        <Menu checkedValues={{ reach: [reach] }} onCheckedValueChange={(_, d) => { const r = d.checkedItems[0] === 'world' ? 'world' : 'ours'; setReach(r); try { localStorage.setItem(reachKey, r); } catch { /* blocked */ } send({ t: 'reach', reach: r }); }}>
          <MenuTrigger disableButtonEnhancement>
            <Button size="small" icon={reach === 'ours' ? <Desktop20Regular style={{ color: '#0891b2' }} /> : <Globe20Regular style={{ color: '#ea580c' }} />} aria-label="Reach">
              {reach === 'ours' ? 'Our sites' : 'Open to the world'} <ChevronDown12Regular />
            </Button>
          </MenuTrigger>
          <MenuPopover><MenuList>
            <MenuItemRadio name="reach" value="ours" secondaryContent="default">Our sites: {BOX} and our servers</MenuItemRadio>
            <MenuItemRadio name="reach" value="world">Open to the world: any site</MenuItemRadio>
            <MenuDivider />
            <MenuItem icon={<Edit16Regular />} onClick={() => setEditing2(true)}>Edit our servers…</MenuItem>
          </MenuList></MenuPopover>
        </Menu>
        {editing2 && <OurServersDialog onClose={() => setEditing2(false)} />}
        <ProjectPages session={session} onOpen={go} />
        <Tooltip content="Back" relationship="label"><Button size="small" appearance="subtle" icon={<ArrowLeft20Regular />} onClick={() => send({ t: 'back' })} /></Tooltip>
        <Tooltip content="Forward" relationship="label"><Button size="small" appearance="subtle" icon={<ArrowRight20Regular />} onClick={() => send({ t: 'forward' })} /></Tooltip>
        <Tooltip content="Reload" relationship="label"><Button size="small" appearance="subtle" icon={<ArrowClockwise20Regular />} onClick={() => send({ t: 'reload' })} /></Tooltip>
        <Input size="small" style={{ flex: 1, minWidth: 120 }} contentBefore={<Globe20Regular />} aria-label="Address"
          placeholder={`Type an address or search (localhost:5173 opens a dev server on ${BOX})`}
          value={editing ? typed : url} onFocus={(e) => { setEditing(true); setTyped(url); e.target.select(); }} onBlur={() => setEditing(false)}
          onChange={(_, d) => setTyped(d.value)} onKeyDown={(e) => { if (e.key === 'Enter') go(typed); if (e.key === 'Escape') { setEditing(false); canvas.current?.focus(); } }} />
        <Tooltip content={picking ? 'Pick is on: click elements on the page to say what should change. Esc or click here to stop.' : 'Pick elements on the page and say what should change; Claude gets each one with a screenshot and where it is made'} relationship="description">
          <Button size="small" data-testid="pick-toggle" appearance={picking ? 'primary' : 'secondary'} icon={<CursorClick20Regular style={picking ? undefined : { color: PICK_COLOR }} />}
            disabled={!url || conn !== 'open'} onClick={() => { send({ t: 'pick', on: !picking }); canvas.current?.focus(); }}
            style={picking ? { background: PICK_COLOR, border: 'none' } : undefined}>{picking ? 'Picking…' : 'Pick'}</Button>
        </Tooltip>
        <Tooltip content="Draw on a picture of the page before it goes to Claude: a red pen for circling, a yellow highlighter and numbered notes. Next page goes through a long document page by page" relationship="description">
          <Button size="small" data-testid="page-markup-toggle" icon={<Pen20Regular style={{ color: '#dc2626' }} />} disabled={!url || conn !== 'open' || pageMarkup}
            onClick={() => setPageMarkup(true)}>Mark up</Button>
        </Tooltip>
        <Tooltip content="Take a picture of the page as it is now. When Claude's next turn ends, the page reloads, is photographed again, and the Before / after view shows the two with the changes outlined" relationship="description">
          <Button size="small" data-testid="snap-before" icon={<SplitVertical20Regular style={{ color: '#ec4899' }} />} disabled={!url || conn !== 'open' || !!shooting} onClick={() => void snapBefore()}>{shooting === 'before' ? 'Taking it…' : 'Snap before'}</Button>
        </Tooltip>
        <Slot name="browser.button" props={{ session, win: winId }} />
        <Tooltip content="Screenshot the whole page instead of just what is visible" relationship="label">
          <Switch label="Whole page" checked={whole} onChange={(_, d) => setWhole(d.checked)} />
        </Tooltip>
        <Button size="small" appearance="primary" icon={<Camera20Filled />} disabled={busy || !url || conn !== 'open'} onClick={() => void sendToClaude()}
          style={{ background: 'linear-gradient(135deg,#f97316,#db2777)', border: 'none' }}>{busy ? 'Saving…' : 'Send to Claude'}</Button>
        <Tooltip content="Draw this page on a Design board as shapes you can rearrange, then send the changes to Claude" relationship="description">
          <Button size="small" icon={<Whiteboard20Regular style={{ color: '#9333ea' }} />} disabled={!url || conn !== 'open'} onClick={() => setToBoard(true)}>To Design board</Button>
        </Tooltip>
        {toBoard && <ToBoardDialog session={session} winId={winId} title={title} url={url} onClose={() => setToBoard(false)}
          onSent={(b) => { setMsg({ intent: 'success', text: `Sent to the Design board "${b}": it opens in this worksheet's Design board window.` }); setTimeout(() => setMsg(null), 6000); }} />}
      </div>
      <div>
        {production && <div data-testid="production-banner" style={{ background: '#dc2626', color: '#fff', fontWeight: 700, padding: '4px 10px', letterSpacing: '.03em' }}>PRODUCTION · {production} · real data: clicks here change the live system</div>}
        {msg && <MessageBar intent={msg.intent}><MessageBarBody>{msg.text}{conn === 'closed' && <Button size="small" appearance="transparent" onClick={() => { setMsg(null); setGen((g) => g + 1); }}>Reopen</Button>}
          {msg.picture && <Button size="small" appearance="transparent" data-testid="browser-markup" onClick={() => { setMarking(msg.picture!); setMsg(null); }}
            title="Draw on the screenshot (pen, arrow, box, circle, text), crop it or blur part of it before it goes to Claude">Mark up</Button>}</MessageBarBody></MessageBar>}
        {marking && (
          <MarkupEditor sessionId={session.id} file={marking} onClose={() => setMarking(null)}
            onSaved={(r, from) => {
              pictureSaved(session.id, from, r);
              setMsg({ intent: 'success', text: `The marked copy is in the message box${r.removed.length ? '; the original was removed from the uploads folder' : ''}. Type a note and press Send.` });
              setTimeout(() => setMsg(null), 6000);
            }} />
        )}
        {unsent && (
          <div data-testid="pick-unsent" style={{ display: 'grid', gap: 6, padding: '6px 8px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorPaletteYellowBackground1 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <Text style={{ flex: 1, minWidth: 200 }}>Your picks are ready but couldn't go in the message box: {unsent.why}{unsent.copied ? " They're on the clipboard too." : ''}</Text>
              <Button size="small" appearance="primary" disabled={sending} onClick={() => void retryUnsent()}>Try again</Button>
              <Button size="small" onClick={() => void copyUnsent()}>Copy</Button>
              <Button size="small" appearance="subtle" onClick={() => patchPicks({ unsent: null })}>Discard</Button>
            </div>
            {!unsent.copied && <Textarea readOnly value={unsent.text} rows={4} aria-label="Your picks, to copy" onFocus={(e) => e.target.select()} />}
          </div>
        )}
        {picks.length > 0 && (
          <div data-testid="pick-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', padding: '5px 8px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2 }}>
            <Text weight="semibold">{picks.length} picked:</Text>
            {picks.map((p) => (
              <Button key={p.id} size="small" appearance={openPick === p.id ? 'primary' : 'outline'} onClick={() => setOpenPick(openPick === p.id ? null : p.id)} title={p.pageUrl}
                style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                <b style={{ color: openPick === p.id ? undefined : PICK_COLOR, marginRight: 4 }}>{p.n}</b>{notes[p.id]?.trim() || pickLabel(p)}{!notes[p.id]?.trim() && <i style={{ opacity: .6, marginLeft: 4 }}>no note yet</i>}
              </Button>
            ))}
            <span style={{ flex: 1 }} />
            <Button size="small" appearance="subtle" onClick={() => { send({ t: 'clearPicks' }); setOpenPick(null); }}>Clear all</Button>
            <Button size="small" appearance="primary" icon={<Send20Filled />} data-testid="pick-send" disabled={sending || conn !== 'open'} onClick={() => void sendPicks()}
              style={{ background: 'linear-gradient(135deg,#f97316,#db2777)', border: 'none' }}>{sending ? 'Getting them ready…' : `Send ${picks.length === 1 ? 'it' : `all ${picks.length}`} to Claude`}</Button>
          </div>
        )}
        {cmp.compare && !cmp.open && (
          <div data-testid="compare-bar" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', padding: '5px 8px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2 }}>
            <Text style={{ flex: 1, minWidth: 200 }}>
              Before picture taken at {clock(cmp.compare.before.at)}{cmp.compare.after ? `, after picture at ${clock(cmp.compare.after.at)}` : ''}.
              {wait?.compare ? ' The after picture is taken when Claude\'s turn ends.' : ''}
            </Text>
            {cmp.compare.after && <Button size="small" data-testid="compare-show" onClick={() => patchCmp({ open: true })}>Show</Button>}
            <Button size="small" data-testid="compare-now" disabled={!!shooting || conn !== 'open'} onClick={() => void takeAfter()}>{shooting === 'after' ? 'Taking it…' : 'Compare now'}</Button>
            <Button size="small" appearance="subtle" data-testid="compare-discard" onClick={endCompare}>Discard</Button>
          </div>
        )}
      </div>
      <div style={{ position: 'relative', minHeight: 0, overflow: 'hidden' }}>
        <canvas ref={canvas} tabIndex={0} data-keys-captured title={title} aria-label={`Browser: ${title || url || 'empty'}`}
          onFocus={() => setPasteTarget({
            label: 'the Browser window page', usable: () => onScreen(canvas.current), focus: () => canvas.current?.focus(),
            accepts: (t) => t.length <= 100_000, // the browser service types at most 100,000 characters (server/src/services/browser.ts)
            insert: (t) => { canvas.current?.focus(); send({ t: 'text', text: t }); return true; },
          })}
          style={{ width: '100%', height: '100%', display: 'block', outline: picking ? `3px solid ${PICK_COLOR}` : 'none', outlineOffset: -3, cursor: picking ? 'crosshair' : 'default', background: url ? '#fff' : tokens.colorNeutralBackground2 }}
          onMouseDown={(e) => {
            canvas.current?.focus(); e.preventDefault();
            // A move still waiting for the next frame would arrive after this press. The pointer has to be over the spot
            // first, so the move is sent now: Pick's inspect mode selects only what is hovered, and pages see the hover too.
            cancelAnimationFrame(moveRaf.current);
            send({ t: 'mouse', type: 'move', ...point(e), mods: mods(e) });
            send({ t: 'mouse', type: 'down', ...point(e), button: BTN[e.button] ?? 'left', clicks: e.detail || 1, mods: mods(e) });
          }}
          onMouseUp={(e) => send({ t: 'mouse', type: 'up', ...point(e), button: BTN[e.button] ?? 'left', clicks: e.detail || 1, mods: mods(e) })}
          onMouseMove={(e) => { const p = point(e), m = mods(e); cancelAnimationFrame(moveRaf.current); moveRaf.current = requestAnimationFrame(() => send({ t: 'mouse', type: 'move', ...p, mods: m })); }}
          onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e) => onKey(e, 'down')} onKeyUp={(e) => onKey(e, 'up')} />
        {picks.length > 0 && <PickLayer picks={picks} notes={notes} setNote={(id, t) => setNotes((n) => ({ ...n, [id]: t }))} openId={openPick} setOpenId={(id) => { setOpenPick(id); if (!id) canvas.current?.focus(); }}
          view={view} sessionId={session.id} onRemove={(id) => send({ t: 'unpick', id })} />}
        {pageMarkup && (
          <PageMarkup key={`${session.id}:${winId}`} sessionId={session.id} winId={winId} toMessageBox={markupToBox}
            onClose={(note) => {
              setPageMarkup(false);
              savedKnown.current = false; savedCheck.current = Promise.resolve(false); // nothing is left half done any more
              canvas.current?.focus();
              if (note) { setMsg(note); setTimeout(() => setMsg((m) => (m?.text === note.text ? null : m)), 8000); }
            }} />
        )}
        {cmp.open && cmp.compare?.after && (
          <BeforeAfter sessionId={session.id} win={winId} compare={{ ...cmp.compare, after: cmp.compare.after }} busy={shooting === 'after'}
            onLooksRight={endCompare} onNotYet={notYet} onRetake={() => void takeAfter()} onClose={() => { patchCmp({ open: false }); canvas.current?.focus(); }} />
        )}
        {!url && conn === 'open' && (
          // Empty: the sites this server serves, grouped by project, in a card that scrolls inside the window.
          <div style={{ position: 'absolute', inset: 0, display: 'grid', gridTemplate: 'minmax(0, 1fr) / minmax(0, 1fr)', placeItems: 'center', padding: 16, pointerEvents: 'none' }}>
            <div data-testid="browser-empty" style={{ textAlign: 'center', display: 'grid', gridTemplateRows: 'auto auto minmax(0, 1fr)', gap: 8, pointerEvents: 'auto', background: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground1, padding: '20px 28px', borderRadius: 12, boxShadow: tokens.shadow16, width: 'min(760px, 100%)', maxHeight: '100%', minHeight: 0, boxSizing: 'border-box' }}>
              <Text size={500} weight="semibold">A real Chrome, running on {BOX}</Text>
              <Text>Type an address above, or open one of the sites {BOX} serves, listed by project.</Text>
              <EmptySites session={session} onOpen={go} />
            </div>
          </div>
        )}
        {conn === 'connecting' && !url && <Text style={{ position: 'absolute', top: 12, left: 12 }}>Starting the browser…</Text>}
      </div>
    </div>
  );
}
