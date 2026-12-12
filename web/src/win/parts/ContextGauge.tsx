import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Input, Menu, MenuGroup, MenuGroupHeader, MenuItem, MenuList,
  MenuPopover, MenuTrigger, Popover, PopoverSurface, PopoverTrigger, Spinner, Text, makeStyles, tokens,
} from '@fluentui/react-components';
import { ArrowMinimize20Regular, DocumentArrowRight20Regular, Open20Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { forYou } from '../../lib/testRuns';
import type { ContextDetail, ContextLive, ContextZone, SessionView } from '../../lib/types';
import { fmtTokens } from './tokens';
import { ago } from './actions';
import { fmtTime } from './askClaude';
import { freshJustNow, handoffStage, sendHandoff, startFromHandoff, type HandoffMode } from './handoff';

/** Context gauge: how full the session's context window is, against the point it auto-compacts at. */

export const ZONE_COLOR: Record<ContextZone, string> = { green: '#16a34a', yellow: '#eab308', red: '#dc2626', unknown: '#94a3b8' };
const ZONE_WORD: Record<ContextZone, string> = { green: 'plenty of room', yellow: 'getting full', red: 'close to auto-compacting', unknown: 'not measured yet' };

export function useContextLive(sessionId: string): ContextLive | undefined {
  return useApp((a) => a.contextLive[sessionId]);
}

/** One line for tooltips and the meter. */
export function contextLine(c: ContextLive | undefined): string {
  if (!c) return 'Context: not measured yet (shows after Claude replies)';
  if (c.tokens === null) return c.compactedAt ? `Compacted ${ago(c.compactedAt)}: measuring after Claude's next reply` : 'Context: measuring…';
  if (!c.threshold) return `Context: ${fmtTokens(c.tokens)} tokens (window size unknown)`;
  return `Context: ${fmtTokens(c.tokens)} of ${fmtTokens(c.threshold)} before auto-compact · ${Math.round(c.percent ?? 0)}% · ${ZONE_WORD[c.zone]}`;
}

/** The small bar on a worksheet tab. */
export function TabGauge({ sessionId }: { sessionId: string }) {
  const c = useContextLive(sessionId);
  if (!c) return null;
  const pct = Math.min(100, c.percent ?? 0);
  return (
    <span title={contextLine(c)} data-testid="tab-gauge" data-zone={c.zone}
      style={{ display: 'inline-block', width: 34, height: 6, borderRadius: 3, background: tokens.colorNeutralBackground5, overflow: 'hidden', marginLeft: 8, verticalAlign: 'middle', flexShrink: 0 }}>
      <span style={{ display: 'block', width: `${c.tokens === null ? 0 : Math.max(4, pct)}%`, height: '100%', background: ZONE_COLOR[c.zone], transition: 'width .4s' }} />
    </span>
  );
}

/** Compact now: type /compact into the session, with what the summary should keep (server's routes/v2.ts). */
export const compactSession = (tmux: string, instructions: string) => api(`/api/sessions/${encodeURIComponent(tmux)}/compact`, { body: { instructions } });
const COMPACT_HINT = 'Claude will summarize the conversation so far and carry on from the summary. The full transcript is kept.';
const KEEP_PLACEHOLDER = 'What the summary should keep (optional), e.g. the open bugs and file names';

const useStyles = makeStyles({
  meter: { display: 'grid', gap: '4px', cursor: 'pointer', borderRadius: '6px', ':hover': { background: tokens.colorSubtleBackgroundHover } },
  top: { display: 'flex', justifyContent: 'space-between', gap: '8px' },
  muted: { color: tokens.colorNeutralForeground3 },
  pop: { width: '520px', display: 'grid', gap: '12px' },
  row: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  legend: { display: 'grid', gridTemplateColumns: '14px 1fr auto', gap: '4px 8px', alignItems: 'center', fontSize: tokens.fontSizeBase200 },
});

/** The "Context" meter in the Conversation window; click for the details. */
export function ContextMeter({ session }: { session: SessionView }) {
  const s = useStyles();
  const c = useContextLive(session.id);
  const [open, setOpen] = useState(false);
  const pct = Math.min(100, c?.percent ?? 0);
  const right = !c ? 'not measured yet' : c.tokens === null ? 'measuring…' : c.threshold ? `${fmtTokens(c.tokens)} of ${fmtTokens(c.threshold)} · ${Math.round(c.percent ?? 0)}%` : `${fmtTokens(c.tokens)} tokens`;
  return (
    <Popover open={open} onOpenChange={(_, d) => setOpen(d.open)} positioning="below-end" withArrow>
      <PopoverTrigger disableButtonEnhancement>
        <div className={s.meter} role="button" tabIndex={0} data-testid="context-meter" aria-label="Context gauge: show details" title="Click for the history, what fills it, and Compact now">
          <div className={s.top}><Text weight="semibold">Context</Text><Text>{right}</Text></div>
          <div style={{ height: 10, borderRadius: 5, background: tokens.colorNeutralBackground5, overflow: 'hidden' }}>
            <div style={{ width: `${c?.tokens === null ? 0 : pct}%`, height: '100%', background: ZONE_COLOR[c?.zone ?? 'unknown'], transition: 'width .4s' }} />
          </div>
          <Text size={200} className={s.muted}>{c ? (c.tokens === null ? contextLine(c).replace(/^Context: /, '') : ZONE_WORD[c.zone]) : 'Shows after Claude replies'}</Text>
        </div>
      </PopoverTrigger>
      <PopoverSurface>{open && <ContextDetailView session={session} onDone={() => setOpen(false)} />}</PopoverSurface>
    </Popover>
  );
}

/** Half-circle fuel gauge: green to 70%, yellow to 90%, red to the auto-compact point; the needle is now. */
function FuelGauge({ c }: { c: ContextLive | null }) {
  const W = 220, R = 90, cx = W / 2, cy = 100;
  const at = (p: number) => { const a = Math.PI * (1 - Math.min(1, Math.max(0, p / 100))); return [cx + R * Math.cos(a), cy - R * Math.sin(a)] as const; };
  const arc = (from: number, to: number, color: string) => { const [x1, y1] = at(from), [x2, y2] = at(to); return <path d={`M ${x1} ${y1} A ${R} ${R} 0 0 1 ${x2} ${y2}`} stroke={color} strokeWidth={16} fill="none" />; };
  const p = c?.tokens === null || !c ? null : Math.min(100, c.percent ?? 0);
  const [nx, ny] = at(p ?? 0);
  return (
    <svg width={W} height={118} viewBox={`0 0 ${W} 118`} role="img" aria-label={contextLine(c ?? undefined)}>
      {arc(0, 70, ZONE_COLOR.green)}{arc(70, 90, ZONE_COLOR.yellow)}{arc(90, 100, ZONE_COLOR.red)}
      {p !== null && <line x1={cx} y1={cy} x2={nx} y2={ny} stroke={tokens.colorNeutralForeground1} strokeWidth={3} strokeLinecap="round" />}
      <circle cx={cx} cy={cy} r={6} fill={tokens.colorNeutralForeground1} />
      <text x={cx} y={cy + 17} textAnchor="middle" fontSize="15" fontWeight="700" fill={tokens.colorNeutralForeground1}>{p === null ? '—' : `${Math.round(c?.percent ?? 0)}%`}</text>
      <text x={8} y={cy + 14} fontSize="10" fill={tokens.colorNeutralForeground3}>E</text>
      <text x={W - 14} y={cy + 14} fontSize="10" fill={tokens.colorNeutralForeground3}>F</text>
    </svg>
  );
}

/** Fill over time, with the auto-compact line and a mark where it compacted. */
function History({ d }: { d: ContextDetail }) {
  const W = 480, H = 90, pad = 4;
  const pts = d.history;
  const cs = d.compactions.filter((c) => pts.length && c.t >= pts[0].t);
  if (pts.length < 2) return <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>The history fills in as Claude works.</Text>;
  const t0 = pts[0].t, t1 = Math.max(pts[pts.length - 1].t, ...cs.map((c) => c.t), t0 + 1); // a compaction just now still shows
  const top = Math.max(d.live?.threshold ?? 0, ...pts.map((p) => p.tokens)) * 1.05;
  const x = (t: number) => pad + ((t - t0) / (t1 - t0)) * (W - 2 * pad);
  const y = (v: number) => H - pad - (v / top) * (H - 2 * pad);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'} ${x(p.t).toFixed(1)} ${y(p.tokens).toFixed(1)}`).join(' ');
  return (
    <svg width={W} height={H + 14} viewBox={`0 0 ${W} ${H + 14}`} role="img" aria-label="How fast the context has been filling" data-testid="context-history">
      {d.live?.threshold ? <><line x1={pad} x2={W - pad} y1={y(d.live.threshold)} y2={y(d.live.threshold)} stroke={ZONE_COLOR.red} strokeDasharray="4 3" />
        <text x={W - pad} y={y(d.live.threshold) - 3} textAnchor="end" fontSize="10" fill={ZONE_COLOR.red}>auto-compact</text></> : null}
      <path d={line} fill="none" stroke="#2563eb" strokeWidth={2} />
      {cs.map((c, i) => {
        const nearEnd = x(c.t) > W - 110;
        return (
          <g key={i}><line x1={x(c.t)} x2={x(c.t)} y1={pad} y2={H - pad} stroke="#7c3aed" strokeWidth={2} />
            <text x={nearEnd ? x(c.t) - 3 : x(c.t) + 3} textAnchor={nearEnd ? 'end' : 'start'} y={pad + 9} fontSize="10" fill="#7c3aed">{c.trigger === 'manual' ? 'compacted (you)' : 'compacted'}</text></g>
        );
      })}
      <text x={pad} y={H + 12} fontSize="10" fill={tokens.colorNeutralForeground3}>{new Date(t0).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</text>
      <text x={W - pad} y={H + 12} textAnchor="end" fontSize="10" fill={tokens.colorNeutralForeground3}>now</text>
    </svg>
  );
}

const GROUPS: Array<{ key: keyof NonNullable<ContextDetail['breakdown']>['groups']; label: string; color: string }> = [
  { key: 'instructions', label: 'Instructions (system prompt, CLAUDE.md, memory)', color: '#2563eb' },
  { key: 'tools', label: 'Tools, agents and skills', color: '#0d9488' },
  { key: 'files', label: 'Files Claude read (estimate)', color: '#d97706' },
  { key: 'conversation', label: 'The conversation itself', color: '#7c3aed' },
  { key: 'reserved', label: 'Kept free for compacting', color: '#94a3b8' },
  { key: 'free', label: 'Free', color: tokens.colorNeutralBackground5 },
];

function Breakdown({ b }: { b: NonNullable<ContextDetail['breakdown']> }) {
  const s = useStyles();
  const total = GROUPS.reduce((n, g) => n + b.groups[g.key], 0) || 1;
  return (
    <div style={{ display: 'grid', gap: 8 }} data-testid="context-breakdown">
      <div style={{ display: 'flex', height: 14, borderRadius: 4, overflow: 'hidden', border: `1px solid ${tokens.colorNeutralStroke2}` }}>
        {GROUPS.map((g) => b.groups[g.key] > 0 && <div key={g.key} title={`${g.label}: ${fmtTokens(b.groups[g.key])}`} style={{ width: `${(b.groups[g.key] / total) * 100}%`, background: g.color }} />)}
      </div>
      <div className={s.legend}>
        {GROUPS.map((g) => [
          <span key={`${g.key}c`} style={{ width: 12, height: 12, borderRadius: 3, background: g.color, border: `1px solid ${tokens.colorNeutralStroke2}` }} />,
          <span key={`${g.key}l`}>{g.label}</span>,
          <span key={`${g.key}n`} style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtTokens(b.groups[g.key])}</span>,
        ])}
      </div>
      <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
        Claude Code's own /context estimate after its last reply ({ago(b.at)}). "Files Claude read" is CodeWorks' estimate of the Read results inside the conversation.
      </Text>
    </div>
  );
}

/** The detail view: gauge, turns left, history, breakdown, Compact now. */
export function ContextDetailView({ session, onDone }: { session: SessionView; onDone?: () => void }) {
  const s = useStyles();
  const live = useContextLive(session.id);
  const [d, setD] = useState<ContextDetail | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [err, setErr] = useState(''); // Compact now
  const [showBreakdown, setShowBreakdown] = useState(false);
  const [asking, setAsking] = useState(false);
  const [keep, setKeep] = useState('');
  const [busy, setBusy] = useState(false);
  const loaded = useRef(0);
  useEffect(() => {
    let alive = true;
    const t = window.setTimeout(() => {
      api<ContextDetail>(`/api/sessions/${encodeURIComponent(session.id)}/context${showBreakdown ? '?breakdown=1' : ''}`)
        .then((x) => { if (alive) { setD(x); setLoadErr(''); loaded.current = Date.now(); } }).catch((e) => alive && setLoadErr((e as Error).message));
    }, loaded.current ? 1500 : 0); // refresh as the gauge moves, at most every 1.5 s
    return () => { alive = false; window.clearTimeout(t); };
  }, [session.id, live?.at, live?.tokens, showBreakdown]);

  const compact = async () => {
    if (!session.tmux) return;
    setBusy(true); setErr('');
    try { await compactSession(session.tmux, keep); setAsking(false); setKeep(''); onDone?.(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const c = live ?? d?.live ?? null;
  const working = session.status === 'working';
  return (
    <div className={s.pop} data-testid="context-detail">
      <div className={s.row} style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
        <FuelGauge c={c} />
        <div style={{ display: 'grid', gap: 4, minWidth: 0 }}>
          <Text weight="semibold" size={400}>Context window</Text>
          <Text>{c?.tokens != null ? `${c.tokens.toLocaleString()} tokens in use` : c?.compactedAt ? `Compacted ${ago(c.compactedAt)}; measuring after the next reply` : 'Not measured yet'}</Text>
          {c?.threshold ? <Text size={200} className={s.muted}>Auto-compacts at {c.thresholdExact ? '' : 'about '}{c.threshold.toLocaleString()}{c.window ? ` (window ${c.window.toLocaleString()})` : ''}{c.autoCompact ? '' : ' · auto-compact is off'}</Text> : null}
          <Text weight="semibold" style={{ color: ZONE_COLOR[c?.zone ?? 'unknown'] }}>
            {d === null ? '' : d.turnsLeft === null ? 'Not enough turns yet to estimate how many are left' : d.turnsLeft === 0 ? 'It may auto-compact on the next turn' : `About ${d.turnsLeft} more turn${d.turnsLeft === 1 ? '' : 's'} before it auto-compacts`}
          </Text>
          {d?.perTurn ? <Text size={200} className={s.muted}>Recent turns added about {fmtTokens(d.perTurn)} each</Text> : null}
        </div>
      </div>
      {d === null && !loadErr ? <Spinner size="tiny" /> : d && <History d={d} />}
      <div className={s.row}>
        <Button size="small" appearance="subtle" onClick={() => setShowBreakdown((v) => !v)} aria-expanded={showBreakdown}>{showBreakdown ? 'Hide breakdown' : 'Show breakdown'}</Button>
        <span style={{ flex: 1 }} />
        {!asking && <Button size="small" icon={<ArrowMinimize20Regular />} disabled={!session.tmux || working} onClick={() => setAsking(true)}
          title={!session.tmux ? 'Only for sessions running in CodeWorks' : working ? 'Wait until Claude is idle (or press Stop)' : 'Summarize the conversation now to free up room'}>Compact now</Button>}
      </div>
      {showBreakdown && (d?.breakdown ? <Breakdown b={d.breakdown} /> : <Text size={200} className={s.muted}>The breakdown shows after Claude's next reply in a session started from CodeWorks.</Text>)}
      {asking && (
        <div style={{ display: 'grid', gap: 6, padding: 8, borderRadius: 6, background: tokens.colorNeutralBackground2 }}>
          <Text size={200}>{COMPACT_HINT}</Text>
          <Input size="small" placeholder={KEEP_PLACEHOLDER} value={keep} onChange={(_, v) => setKeep(v.value)} />
          <div className={s.row}><Button size="small" appearance="primary" disabled={busy} onClick={() => void compact()}>{busy ? 'Sending…' : 'Compact'}</Button><Button size="small" onClick={() => setAsking(false)}>Cancel</Button></div>
        </div>
      )}
      {(err || loadErr) && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>{err || loadErr}</Text>}
    </div>
  );
}

/** The alert menu's Compact now: the same question as the Context meter's (what to keep), as a dialog. */
function CompactDialog({ session, label, onClose }: { session: SessionView; label: string; onClose: () => void }) {
  const [keep, setKeep] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    if (!session.tmux) return;
    setBusy(true); setErr('');
    try { await compactSession(session.tmux, keep); onClose(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface style={{ maxWidth: 560 }}>
        <DialogBody>
          <DialogTitle>Compact {label} now?</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 8 }}>
            <Text>{COMPACT_HINT}</Text>
            <Input placeholder={KEEP_PLACEHOLDER} value={keep} onChange={(_, v) => setKeep(v.value)} aria-label="What the summary should keep" />
            {err && <Text size={200} data-testid="context-alert-compact-error" style={{ color: tokens.colorPaletteRedForeground1 }}>{err}</Text>}
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Cancel</Button>
            <Button appearance="primary" disabled={busy} onClick={() => void go()}>{busy ? 'Sending…' : 'Compact'}</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/**
 * Title-bar alert while a session is close to auto-compacting (red), plus a browser notification when one gets there
 * (with notifications on in Settings). Clicking opens its menu (Handoff in one flow): for each such session Handoff (continue
 * here, fresh: CodeWorks clears the session itself once the file is written) and Handoff to a new session (and, once the file
 * is written, Start the new session above them), Compact now and Open. A session a new one already carries on from
 * (its handoff continued) is on its way out: it no longer lights the alert or notifies.
 */
export function ContextAlerts({ label, open }: { label: (s: SessionView) => string; open: (s: SessionView) => void }) {
  const live = useApp((a) => a.contextLive);
  // CodeWorks' own test sessions (lib/testRuns.ts) never light this alert or notify.
  const all = useApp((a) => a.sessions);
  const showHidden = useApp((a) => a.showHidden); // forYou leaves out hidden sessions until "Show them" is on
  const sessions = useMemo(() => forYou(all).filter((x) => !x.handoff?.next && !freshJustNow(x, Date.now())), [all, showHidden]); // carried on, or being cleared or just cleared (continue here, fresh)
  const notify = useApp((a) => a.settings?.notifications);
  // Take the first snapshot only from the server's hello (not the empty store before it), so a reload doesn't notify.
  const ready = useApp((a) => a.connected && a.settings !== null && a.health !== null);
  const seen = useRef<Record<string, ContextZone> | null>(null);
  const [compacting, setCompacting] = useState<SessionView | null>(null);
  const red = sessions.filter((x) => x.status !== 'done' && live[x.id]?.zone === 'red');
  useEffect(() => {
    if (!ready) return;
    const prev = seen.current;
    const now: Record<string, ContextZone> = {};
    for (const [id, c] of Object.entries(live)) now[id] = c.zone;
    seen.current = now;
    if (!prev || !notify || typeof Notification === 'undefined' || Notification.permission !== 'granted') return; // first load: no burst
    for (const x of sessions) {
      if (now[x.id] === 'red' && prev[x.id] !== 'red' && x.status !== 'done') {
        try { new Notification('CodeWorks: context nearly full', { body: `${label(x)}: ${contextLine(live[x.id])}`, tag: `cw-context-${x.id}` }); } catch { /* not allowed */ }
      }
    }
  }, [live, sessions, notify, label, ready]);
  const handoff = async (x: SessionView, mode: HandoffMode = 'fresh') => {
    try { const why = await sendHandoff(x, new Date(), mode); if (why) window.alert(why); } catch (e) { window.alert(`Handoff not sent: ${(e as Error).message}`); }
  };
  const dialog = compacting && <CompactDialog session={compacting} label={label(compacting)} onClose={() => setCompacting(null)} />;
  if (!red.length) return dialog || null;
  const first = red[0];
  return (
    <>
      <Menu>
        <MenuTrigger disableButtonEnhancement>
          <Button size="small" className="cw-flash-red" data-testid="context-alert" style={{ color: '#fff', border: 'none', fontWeight: 700, flexShrink: 0 }}
            title={red.map((x) => `${label(x)}: ${contextLine(live[x.id])}`).join('\n')}>
            {red.length === 1 ? `${label(first)}: context ${Math.round(live[first.id]?.percent ?? 0)}% full` : `${red.length} sessions nearly full`}
          </Button>
        </MenuTrigger>
        <MenuPopover>
          <MenuList data-testid="context-alert-menu">
            {red.map((x) => {
              const stage = handoffStage(x);
              const working = x.status === 'working';
              const asking = x.status === 'needs_input';
              return (
                <MenuGroup key={x.id} data-testid="context-alert-session">
                  <MenuGroupHeader>{label(x)} · context {Math.round(live[x.id]?.percent ?? 0)}% full</MenuGroupHeader>
                  {/* Continue here, fresh is under way: CodeWorks clears the session itself once Claude's turn ends. */}
                  {stage === 'written' && x.handoff?.mode === 'fresh' && x.handoff.fresh?.state !== 'failed' ? (
                    <MenuItem icon={<DocumentArrowRight20Regular />} disabled>{x.handoff.fresh?.state === 'waiting' ? 'Handoff written: waiting to clear (see the Conversation window)' : 'Handoff written: clearing and continuing here…'}</MenuItem>
                  ) : stage === 'written' && (
                    <MenuItem icon={<DocumentArrowRight20Regular style={{ color: '#7c3aed' }} />} onClick={() => startFromHandoff(x)}>Start the new session</MenuItem>
                  )}
                  {stage === 'asked' ? (
                    <MenuItem icon={<DocumentArrowRight20Regular />} disabled>Handoff asked at {fmtTime(x.handoff!.askedAt)}: waiting for the file</MenuItem>
                  ) : (
                    // Also once a file is written: a fresh request replaces the one before (an old file the owner didn't use).
                    // Not while Claude is asking something: typing the request would cancel that question unseen.
                    <>
                      {/* Continue here, fresh is the default (one click); the older way, a new session, is the other item. */}
                      <MenuItem icon={<DocumentArrowRight20Regular style={{ color: stage === 'written' ? undefined : '#7c3aed' }} />} disabled={!x.tmux || asking} onClick={() => void handoff(x, 'fresh')}
                        data-testid="context-alert-handoff"
                        title={!x.tmux ? 'Only for sessions running in CodeWorks' : asking ? 'Claude is asking you something: answer it first (Open)'
                          : stage === 'written' ? `Ask for a fresh handoff instead of the one written at ${fmtTime(x.handoff!.writtenAt!)}, and carry on in this session after clearing it`
                          : 'Continue here, fresh: Claude writes a handoff file, then CodeWorks clears this session (/clear) and sends it the file, so it carries on in the same tab with an almost empty context'}>Handoff</MenuItem>
                      <MenuItem icon={<DocumentArrowRight20Regular />} disabled={!x.tmux || asking} onClick={() => void handoff(x, 'new')}
                        data-testid="context-alert-handoff-new"
                        title={!x.tmux ? 'Only for sessions running in CodeWorks' : asking ? 'Claude is asking you something: answer it first (Open)'
                          : 'Ask Claude to stop at a safe point and write a handoff file, so a new session can carry on with a fresh context'}>Handoff to a new session</MenuItem>
                    </>
                  )}
                  <MenuItem icon={<ArrowMinimize20Regular />} disabled={!x.tmux || working} onClick={() => setCompacting(x)}
                    title={!x.tmux ? 'Only for sessions running in CodeWorks' : working ? 'Wait until Claude is idle (or press Stop)' : 'Summarize the conversation now to free up room'}>Compact now…</MenuItem>
                  <MenuItem icon={<Open20Regular />} onClick={() => open(x)}>Open</MenuItem>
                </MenuGroup>
              );
            })}
          </MenuList>
        </MenuPopover>
      </Menu>
      {dialog}
    </>
  );
}
