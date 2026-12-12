import { Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  FluentProvider, Button, Text, Tooltip, Menu, MenuTrigger, MenuPopover, MenuList, MenuItem, makeStyles, tokens, mergeClasses, Spinner, Popover, PopoverTrigger, PopoverSurface,
} from '@fluentui/react-components';
import {
  AddCircle24Color, Play20Filled, ArrowSync20Regular, AppsAddIn24Regular, LayoutRowTwoSplitBottom20Regular, Save20Regular, Star20Color,
  Checkmark20Regular, Dismiss20Regular, Stop20Regular, Rename20Regular, WeatherMoon20Regular, WeatherSunny20Regular, FullScreenMaximize20Regular,
  FullScreenMinimize20Regular, Apps20Color, TextFontSize20Regular, SignOut20Regular, AlertUrgent20Filled, Settings20Color,
  ArrowReset20Regular, ChevronDown12Regular, BookLetter20Regular, TextBulletListLtr20Regular, Rocket20Regular,
} from '@fluentui/react-icons';
import { useApp } from '../store/app';
import { allowChoice, answerShown, shownPrompt } from '../lib/answer';
import { api } from '../lib/api';
import { publish } from '../lib/channel';
import { useNav, go, type Page } from './nav';
import { TABS, type Tab } from './tabs';
import { lightTheme, darkTheme, autoScale } from './theme';
import NewSessionDialog from './parts/NewSessionDialog';
import type { StartLinkOpen } from '../features/start-links/StartLinkBanner';
import type { FromHandoff } from './parts/handoff';
import Logo from './parts/Logo';
import { CONTINUE_LAST_TITLE, confirmOutsideRunning, lastUsedSession, openOrContinue, openSheet } from './parts/actions';
import { useWorkbook, VIEWS, VIEW_KINDS_AZ, addGroupTo, type ViewKind } from './workbook';
import { ShowAllWindows } from './ShowAllWindows';
import { FitMenu } from './fitMenu';
import { useKeyboardUp } from '../lib/keyboard';
import GroupMenuItems from './parts/GroupMenuItems';
import { startScreens, reloadAll, templateFromScreens, applyTemplateEverywhere } from './screens';
import ScreensGroup, { recountScreens } from './screens/ScreensGroup';
import type { SessionView, Settings } from '../lib/types';
import { bareLabel, labelFor, sessionLabel } from '../lib/sessionLabel';
import './win.css';
import { lazyPage } from '../lib/lazyPage';
import { forYou } from '../lib/testRuns';
import PageBoundary from './parts/PageBoundary';
import LayoutPicker from './parts/LayoutPicker';
import { useAccounts, type AccountInfo } from './parts/AccountTag';
import { fmtResetAt, fmtTokens, fmtUntil, useProjectTokens } from './parts/tokens';
import ClipboardHistory, { ClipboardButton } from './parts/ClipboardHistory';
import { ContextAlerts } from './parts/ContextGauge';
import ErrorAlerts from './parts/ErrorAlerts';
import VanishAlerts from './parts/VanishAlerts';
import HearingAlert from './parts/HearingAlert';
import { TempAlert } from './parts/TempSpace';
import StuckAlerts from './parts/StuckAlerts';
import { MatesConfirmHost } from './parts/FolderMates';
import AndroidBadge from './parts/AndroidBadge';
import { oldestWait, statusLine, useClock, useStepBriefs } from './parts/statusLine';
import { openHelp } from '../help/open';
import { BOX } from '../lib/box';
import { Slot } from '../features/Slot';
import { useOfferedKinds } from './kindFeature';
import { isPresenting, usePresenting, usePresentGuard } from '../features/projector/store';
import PresentBar from '../features/projector/PresentBar';

export const VERSION = '3.1';

const Home = lazyPage(() => import('./pages/Home'));
const Workbook = lazyPage(() => import('./pages/Workbook'));
const Wrapped = lazyPage(() => import('./pages/Wrapped'));
const ActivityPage = lazyPage(() => import('./pages/ActivityPage'));
const ControlPage = lazyPage(() => import('./pages/ControlPage'));
const HelpPage = lazyPage(() => import('./pages/Help'));

const PAGE_TAB: Partial<Record<Page, Tab>> = { home: 'home', sessions: 'sessions', activity: 'activity', system: 'activity', control: 'control', settings: 'settings', help: 'help' };

const useStyles = makeStyles({
  // dvh: the visible height, which an on-screen keyboard shrinks (index.html interactive-widget); vh where dvh is unknown.
  root: { display: 'grid', gridTemplateRows: 'auto 1fr', height: ['calc(100vh / var(--cw-scale, 1))', 'calc(100dvh / var(--cw-scale, 1))'], overflow: 'hidden', background: tokens.colorNeutralBackground3, color: tokens.colorNeutralForeground1 },
  // One bar, left to right: brand · menu tabs · this tab's commands · alerts, usage, window buttons. Where it
  // doesn't fit in one row (the owner's smaller screen, about 1480 px), it wraps onto more rows, whole ribbon groups at a time,
  // instead of running off the right edge behind a sideways scrollbar.
  bar: {
    display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '2px 6px', padding: '2px 10px', minHeight: '44px', background: tokens.colorNeutralBackground1, borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    boxShadow: '0 1px 3px rgba(15,23,42,.06)', position: 'relative', overflow: 'hidden',
    '::before': { content: '""', position: 'absolute', left: 0, right: 0, top: 0, height: '3px', background: 'linear-gradient(90deg,#f97316,#ec4899,#7c3aed,#2563eb)' },
  },
  brand: { fontWeight: 700, fontSize: '15px', color: tokens.colorNeutralForeground1, whiteSpace: 'nowrap' },
  ver: { fontSize: '10px', fontWeight: 700, padding: '1px 6px', borderRadius: '999px', background: 'linear-gradient(90deg,#f97316,#ec4899)', color: '#fff' },
  sep: { width: '1px', alignSelf: 'stretch', margin: '8px 6px', background: tokens.colorNeutralStroke2, flexShrink: 0 },
  meter: { display: 'grid', gap: '2px', minWidth: '130px' },
  meterTrack: { height: '6px', borderRadius: '3px', background: tokens.colorNeutralStroke2, overflow: 'hidden' },
  tab: {
    border: 'none', background: 'transparent', padding: '6px 14px', fontSize: tokens.fontSizeBase300, cursor: 'pointer', color: tokens.colorNeutralForeground2, fontFamily: 'inherit',
    borderRadius: '6px', whiteSpace: 'nowrap', ':hover': { background: tokens.colorSubtleBackgroundHover },
  },
  tabOn: { color: '#fff', fontWeight: tokens.fontWeightSemibold, background: 'linear-gradient(135deg,#2563eb,#4f46e5)', ':hover': { background: 'linear-gradient(135deg,#1d4ed8,#4338ca)' } },
  group: { display: 'flex', alignItems: 'center', gap: '2px', paddingLeft: '6px', marginLeft: '2px', borderLeft: `1px solid ${tokens.colorNeutralStroke2}`, flexShrink: 0 },
  big: {
    display: 'flex', alignItems: 'center', gap: '6px', padding: '4px 9px', border: 'none', background: 'transparent', borderRadius: '6px', cursor: 'pointer',
    color: tokens.colorNeutralForeground1, fontFamily: 'inherit', fontSize: '13px', whiteSpace: 'nowrap', fontWeight: 600,
    ':hover': { background: tokens.colorBrandBackground2Hover }, ':disabled': { color: '#94a3b8', cursor: 'default', background: 'transparent', opacity: .6 },
  },
  smallCol: { display: 'flex', alignItems: 'center', gap: '2px' },
  small: {
    display: 'flex', alignItems: 'center', gap: '5px', padding: '4px 8px', border: 'none', background: 'transparent', borderRadius: '6px', cursor: 'pointer',
    color: tokens.colorNeutralForeground1, fontFamily: 'inherit', fontSize: '13px', whiteSpace: 'nowrap',
    ':hover': { background: tokens.colorBrandBackground2Hover }, ':disabled': { color: '#94a3b8', cursor: 'default', background: 'transparent', opacity: .6 },
  },
  content: { minHeight: 0, overflow: 'hidden', position: 'relative' },
  page: { position: 'absolute', inset: 0 },
});

export function liveSessions(sessions: SessionView[]): SessionView[] {
  return sessions.filter((s) => s.status !== 'done' && (s.tmux || Date.now() - s.lastEventAt < 3600_000));
}
/** The sessions waiting on the owner. One whose box can't be reached is left out: nothing can be answered there now. */
export function needsYou(sessions: SessionView[]): SessionView[] {
  return sessions.filter((x) => x.status === 'needs_input' && !(x.host && x.hostDown));
}
// bareLabel, labelFor and sessionLabel live in lib/sessionLabel.ts (the Do Anything box uses them without importing this whole shell).
export { bareLabel, labelFor, sessionLabel };

/**
 * The title bar's flashing "needs you" button: who needs the owner and how long the one that has waited longest has waited
 * ("Login fix needs you · waiting 2 h 10 min"); pointing at it lists each waiting session's status line. A click opens the
 * first one's worksheet (Home when it has no terminal here). Its own small part, so its clock ticks without the whole
 * shell drawing again.
 */
function NeedsYouButton({ needs }: { needs: SessionView[] }) {
  const steps = useStepBriefs();
  const now = useClock();
  return (
    <Button size="small" className="cw-flash" icon={<AlertUrgent20Filled />} data-testid="needs-you" style={{ color: '#111', border: 'none', fontWeight: 700, flexShrink: 0 }}
      title={needs.map((x) => `${sessionLabel(x)}: ${statusLine(x, steps[x.id], now)}`).join('\n')}
      onClick={() => { const x = needs[0]; if (x.tmux) void openSheet({ sessionId: x.id, tmux: x.tmux, cwd: x.cwd }); else go({ page: 'home' }); }}>
      <span data-testid="needs-you-label">{needs.length === 1 ? `${sessionLabel(needs[0])} needs you` : `${needs.length} sessions need you`}</span>
      <span data-testid="needs-you-waited" style={{ fontWeight: 400 }}>&nbsp;· {oldestWait(needs, now)}</span>
    </Button>
  );
}

function Big({ icon, label, onClick, disabled, title }: { icon: ReactNode; label: string; onClick?: () => void; disabled?: boolean; title?: string }) {
  const s = useStyles();
  return <Tooltip content={title ?? label} relationship="description"><button className={s.big} onClick={onClick} disabled={disabled}>{icon}<span>{label}</span></button></Tooltip>;
}
function Small({ icon, label, onClick, disabled, title }: { icon: ReactNode; label: string; onClick?: () => void; disabled?: boolean; title?: string }) {
  const s = useStyles();
  return <Tooltip content={title ?? label} relationship="description"><button className={s.small} onClick={onClick} disabled={disabled}>{icon}{label}</button></Tooltip>;
}
function Group({ label, children }: { label: string; children: ReactNode }) {
  const s = useStyles();
  return <div className={s.group} role="group" aria-label={label}>{children}</div>;
}

/** One usage window as the server keeps it: percent used and when it resets (ISO, or ''). */
type UsageWindow = { percent: number; resetsAt: string } | null;

/** The meter colour: grey once the reset has passed, then green, amber from 70 %, red from 90 %. */
const meterColor = (percent: number, passed: boolean) => (passed ? '#94a3b8' : percent >= 90 ? '#ef4444' : percent >= 70 ? '#f59e0b' : '#22c55e');

/**
 * The top bar's "fuel gauge". With one Claude account: the 5-hour and weekly meters, each with its reset time. With two
 * (Main and claude2): one compact block, a row per account, so both fit where one pair of meters sat. Clicking it opens
 * Claude Code's own /usage report (one column per account).
 */
function UsageMeters() {
  const s = useStyles();
  const limits = useApp((a) => a.limits);
  const byAccount = useApp((a) => a.limitsByAccount);
  const accounts = useAccounts();
  const two = accounts.length >= 2;
  const [reports, setReports] = useState<Partial<Record<'1' | '2', UsageReport | null>>>({});
  const [reportLoading, setReportLoading] = useState(false);
  const loadReport = async (refresh: boolean) => {
    setReportLoading(true);
    try {
      if (!two) {
        const r = (await api<{ report: UsageReport | null }>(`/api/usage/report${refresh ? '?refresh=1' : ''}`)).report;
        setReports({ '1': r });
      } else {
        const got = await Promise.all(accounts.map(async (a) => {
          try { return [a.id, (await api<{ report: UsageReport | null }>(`/api/usage/report?account=${a.id}${refresh ? '&refresh=1' : ''}`)).report] as const; } catch { return [a.id, null] as const; }
        }));
        setReports(Object.fromEntries(got));
      }
    } catch { /* shows "couldn't read" */ } finally { setReportLoading(false); }
  };
  // Re-render every 30 s so the countdowns stay current.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const h = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(h); }, []);
  const bar = (label: string, l: UsageWindow) => {
    if (!l) return null;
    const resets = l.resetsAt ? new Date(l.resetsAt) : null;
    const passed = !!resets && resets.getTime() <= now; // reset happened; numbers refresh with the next reply
    const color = meterColor(l.percent, passed);
    const when = resets ? fmtResetAt(resets, new Date(now)) : '';
    return (
      <Tooltip content={passed ? `${label}: reset at ${when}. New numbers arrive with the next reply in a CodeWorks session, or within about 15 minutes.` : `${label}: ${l.percent}% used${resets ? ` · resets ${resets.toLocaleString([], { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : ''}`} relationship="description">
        <div className={s.meter} data-testid={label === 'Weekly limit' ? 'meter-week' : 'meter-5h'}>
          <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{label} <b style={{ color: passed ? tokens.colorNeutralForeground3 : tokens.colorNeutralForeground1 }}>{passed ? 'reset' : `${Math.round(l.percent)}%`}</b></Text>
          <div className={s.meterTrack}><div style={{ width: `${passed ? 0 : Math.min(100, l.percent)}%`, height: '100%', background: color }} /></div>
          {resets && <Text size={100} style={{ color: tokens.colorNeutralForeground3, whiteSpace: 'nowrap', lineHeight: '12px' }}>{passed ? `reset ${when}` : `resets ${when} · ${fmtUntil(resets.getTime() - now)}`}</Text>}
        </div>
      </Tooltip>
    );
  };
  // One meter of an account's row: "5h [bar] 42%"; its reset time is in the tooltip.
  const mini = (who: string, short: string, label: string, l: UsageWindow, testId: string) => {
    const resets = l?.resetsAt ? new Date(l.resetsAt) : null;
    const passed = !!resets && resets.getTime() <= now;
    const when = resets ? fmtResetAt(resets, new Date(now)) : '';
    const tip = !l ? `${who} ${label}: no reading yet`
      : passed ? `${who} ${label}: reset at ${when}. New numbers arrive with the next reply in a ${who} session, or within about 15 minutes.`
      : `${who} ${label}: ${Math.round(l.percent)}% used${resets ? ` · resets ${when} · ${fmtUntil(resets.getTime() - now)}` : ''}`;
    return (
      <Tooltip key={testId} content={tip} relationship="description">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }} data-testid={testId}>
          <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>{short}</Text>
          <div className={s.meterTrack} style={{ width: 44, flexShrink: 0 }}>{l && <div style={{ width: `${passed ? 0 : Math.min(100, l.percent)}%`, height: '100%', background: meterColor(l.percent, passed) }} />}</div>
          <Text size={200} weight="semibold" style={{ minWidth: 30, textAlign: 'right', whiteSpace: 'nowrap', color: !l || passed ? tokens.colorNeutralForeground3 : tokens.colorNeutralForeground1 }}>{!l ? '–' : passed ? 'reset' : `${Math.round(l.percent)}%`}</Text>
        </span>
      </Tooltip>
    );
  };
  if (!two) {
    if (!limits?.fiveHour && !limits?.week) {
      return <Tooltip content="Your Claude usage limits (weekly, and 5-hour where your plan has one) appear here after the first reply in a session started from CodeWorks." relationship="description"><Text size={200} style={{ color: '#64748b' }}>Usage: waiting for a session</Text></Tooltip>;
    }
    return (
      <Popover positioning="below-end" onOpenChange={(_, d) => { if (d.open) void loadReport(false); }}>
        <PopoverTrigger disableButtonEnhancement>
          <div style={{ display: 'flex', gap: 16, cursor: 'pointer' }} role="button" tabIndex={0} aria-label="Usage details" data-testid="usage-meters">{bar('5-hour limit', limits.fiveHour)}{bar('Weekly limit', limits.week)}</div>
        </PopoverTrigger>
        <PopoverSurface style={{ maxWidth: 560 }}><UsageReportView report={reports['1'] ?? null} loading={reportLoading} onRefresh={() => void loadReport(true)} /></PopoverSurface>
      </Popover>
    );
  }
  const rows = accounts.map((a) => {
    const l = a.id === '2' ? byAccount['2'] ?? null : byAccount['1'] ?? limits;
    const sfx = a.id === '2' ? '-2' : '';
    const has = !!(l?.fiveHour || l?.week);
    return (
      <div key={a.id} style={{ display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }} data-testid={`usage-row-${a.id}`}>
        <Text size={200} weight="semibold" style={{ minWidth: 52, whiteSpace: 'nowrap' }}>{a.name}</Text>
        {/* A reading shows even if the sign-in list is behind; "not signed in" only when there is none. */}
        {!has && !a.loggedIn ? <Text size={200} style={{ color: tokens.colorNeutralForeground3 }} data-testid={`usage-state-${a.id}`}>not signed in</Text>
          : !has ? <Text size={200} style={{ color: tokens.colorNeutralForeground3 }} data-testid={`usage-state-${a.id}`}>waiting for a reading</Text>
          : <>{l?.fiveHour ? mini(a.name, '5h', '5-hour limit', l.fiveHour, `meter-5h${sfx}`) : null}{mini(a.name, 'Week', 'weekly limit', l?.week ?? null, `meter-week${sfx}`)}</>}
      </div>
    );
  });
  return (
    <Popover positioning="below-end" onOpenChange={(_, d) => { if (d.open) void loadReport(false); }}>
      <PopoverTrigger disableButtonEnhancement>
        <div style={{ display: 'grid', gap: 3, cursor: 'pointer', flexShrink: 0 }} role="button" tabIndex={0} aria-label="Usage details, both Claude accounts" data-testid="usage-meters">{rows}</div>
      </PopoverTrigger>
      <PopoverSurface style={{ maxWidth: 780 }}><UsageReportColumns accounts={accounts} reports={reports} loading={reportLoading} onRefresh={() => void loadReport(true)} /></PopoverSurface>
    </Popover>
  );
}

interface UsageReport { text: string; windows: Array<{ label: string; percent: number; resets: string }>; last24h?: { requests: number; sessions: number }; contributors: string[]; fetchedAt: number }

/** The /usage windows of one report, each with its bar. */
function ReportWindows({ report }: { report: UsageReport }) {
  return <>
    {report.windows.map((w) => (
      <div key={w.label} style={{ display: 'grid', gap: 2 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}><Text size={200}>{w.label}</Text><Text size={200} weight="semibold">{w.percent}% · resets {w.resets}</Text></div>
        <div style={{ height: 6, borderRadius: 3, background: tokens.colorNeutralStroke2, overflow: 'hidden' }}><div style={{ width: `${Math.min(100, w.percent)}%`, height: '100%', background: w.percent >= 100 ? '#dc2626' : w.percent >= 70 ? '#f59e0b' : '#22c55e' }} /></div>
      </div>
    ))}
  </>;
}

/** The part of a /usage report that is the same for every account (it counts this whole machine), and the claude.ai link. */
function ReportExtras({ report }: { report: UsageReport | null }) {
  return <>
    {report?.last24h && <Text size={200}>Last 24 h on this machine: <b>{report.last24h.requests.toLocaleString()}</b> requests in <b>{report.last24h.sessions}</b> sessions</Text>}
    {report && report.contributors.length > 0 && (
      <div style={{ display: 'grid', gap: 2 }}>
        <Text size={200} weight="semibold">What drives your usage</Text>
        {report.contributors.map((c) => <Text key={c} size={200}>• {c}</Text>)}
      </div>
    )}
    <a href="https://claude.ai/settings/usage" target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>Usage credits balance and settings on claude.ai ↗</a>
  </>;
}

/** Claude Code's own /usage report, read headless (free) by the server. */
function UsageReportView({ report, loading, onRefresh }: { report: UsageReport | null; loading: boolean; onRefresh: () => void }) {
  if (!report) return <div style={{ padding: 6 }}>{loading ? <Spinner size="tiny" label="Asking Claude Code for /usage…" /> : <Text>Couldn't read /usage right now.</Text>}</div>;
  return (
    <div style={{ display: 'grid', gap: 8 }} data-testid="usage-report">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Text weight="semibold" size={400}>Claude usage</Text>
        <Text size={200} style={{ color: tokens.colorNeutralForeground3, marginLeft: 'auto' }}>from /usage · {new Date(report.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</Text>
        <Button size="small" appearance="subtle" onClick={onRefresh} disabled={loading}>{loading ? '…' : 'Refresh'}</Button>
      </div>
      <ReportWindows report={report} />
      <ReportExtras report={report} />
    </div>
  );
}

/** With two Claude accounts: a /usage column per account, side by side; the machine-wide extras once under both. */
function UsageReportColumns({ accounts, reports, loading, onRefresh }: { accounts: AccountInfo[]; reports: Partial<Record<'1' | '2', UsageReport | null>>; loading: boolean; onRefresh: () => void }) {
  const shared = accounts.map((a) => reports[a.id]).find((r) => r && (r.last24h || r.contributors.length)) ?? null;
  return (
    <div style={{ display: 'grid', gap: 8 }} data-testid="usage-report">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Text weight="semibold" size={400}>Claude usage</Text>
        <Button size="small" appearance="subtle" onClick={onRefresh} disabled={loading} style={{ marginLeft: 'auto' }}>{loading ? '…' : 'Refresh'}</Button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${accounts.length}, minmax(0, 1fr))`, gap: 20 }}>
        {accounts.map((a) => {
          const r = reports[a.id] ?? null;
          return (
            <div key={a.id} style={{ display: 'grid', gap: 8, alignContent: 'start' }} data-testid={`usage-report-${a.id}`}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <Text weight="semibold">{a.name}</Text>
                {r && <Text size={200} style={{ color: tokens.colorNeutralForeground3, marginLeft: 'auto' }}>from /usage · {new Date(r.fetchedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</Text>}
              </div>
              {r ? <ReportWindows report={r} />
                : !a.loggedIn ? <Text size={200}>{a.name} is not signed in.</Text>
                : loading ? <Spinner size="tiny" label={`Asking Claude Code for ${a.name}'s /usage…`} />
                : <Text size={200}>Couldn't read /usage for {a.name} right now.</Text>}
            </div>
          );
        })}
      </div>
      <ReportExtras report={shared} />
    </div>
  );
}

/**
 * Flashing "Using usage credits" pill while a plan limit is maxed: since when, back on the plan when, tokens burned
 * since. The balance itself only exists on claude.ai, so the pill links there. With two Claude accounts each gets its own
 * pill ("Main is using usage credits · plan back in …"), without a token count (the transcripts can't be split by account).
 */
function CreditsWarning() {
  const accounts = useAccounts();
  if (accounts.length < 2) return <CreditsPill />;
  return <>{accounts.map((a) => <CreditsPill key={a.id} account={a.id} name={a.name} />)}</>;
}

function CreditsPill({ account, name }: { account?: '1' | '2'; name?: string }) {
  type Kinds = { input: number; cacheWrite: number; cacheRead: number; output: number; fresh: number; total: number };
  const [c, setC] = useState<{ since: number; windows: string[]; until: number; tokensSince?: number; usageSince?: Kinds } | null>(null);
  const limitsAt = useApp((a) => (account === '2' ? a.limitsByAccount['2']?.at : a.limits?.at));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let live = true;
    const load = () => api<{ credits: typeof c }>(`/api/usage/credits${account ? `?account=${account}` : ''}`).then((r) => live && setC(r.credits)).catch(() => undefined);
    void load();
    const h = setInterval(() => { setNow(Date.now()); void load(); }, 60_000);
    return () => { live = false; clearInterval(h); };
  }, [limitsAt, account]);
  if (!c || c.until <= now) return null;
  const which = c.windows.map((w) => (w === 'week' ? 'weekly' : '5-hour')).join(' and ');
  const back = new Date(c.until);
  const counted = !name && (c.usageSince || c.tokensSince != null); // token counts only while there is one account
  return (
    <Tooltip relationship="description" content={
      <div style={{ display: 'grid', gap: 2 }}>
        <b>{name ? `${name} is using your purchased usage credits` : 'Using your purchased usage credits'}</b>
        <span>The {which} limit was reached{c.since ? ` at ${new Date(c.since).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}; Claude keeps working on credits.</span>
        <span>Back on your plan: {fmtResetAt(back, new Date(now))} ({fmtUntil(c.until - now)})</span>
        {counted && (c.usageSince ? <>
          <span>Used since then (all sessions on this machine), an estimate from Claude Code's transcripts:</span>
          <span>· New tokens: {fmtTokens(c.usageSince.fresh)} (input {fmtTokens(c.usageSince.input)}, cache writes {fmtTokens(c.usageSince.cacheWrite)}, output {fmtTokens(c.usageSince.output)})</span>
          <span>· Cache re-reads: {fmtTokens(c.usageSince.cacheRead)} (cost about a tenth of new input at API prices)</span>
        </> : <span>Used since then: {fmtTokens(c.tokensSince ?? 0)} tokens (all sessions on this machine)</span>)}
        <span style={{ opacity: 0.75 }}>Your credit balance is only shown on claude.ai: click to open it.</span>
      </div>
    }>
      <a href="https://claude.ai/settings/usage" target="_blank" rel="noreferrer" className="cw-credits cw-flash-red" data-testid={account === '2' ? 'credits-warning-2' : 'credits-warning'}>
        {name
          ? `⚠ ${name} on usage credits · back ${fmtUntil(c.until - now)}`
          : `⚠ Using usage credits · ${fmtTokens(c.usageSince?.fresh ?? c.tokensSince ?? 0)} ${c.usageSince ? 'new tokens' : 'tokens'} · plan back ${fmtUntil(c.until - now)}`}
      </a>
    </Tooltip>
  );
}

/** A Claude session id: the server scopes /api/tokens by a session's box only for one of these (as TodoView checks). */
const CLAUDE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A box project as a new box session's tab names it, '<box id>:<project>', never a path. */
const BOX_PROJECT = /^[a-z][a-z0-9-]{0,15}:[^/]/;

/**
 * What the top bar's token chip asks /api/tokens for: the sheet's folder, and its session only when that is a Claude
 * session id. A session on another box without one yet (just started) is not asked about at all: without an id the server
 * has no box to count from, and its folder is a path on the box, not this server's project of the same path.
 */
export function chipTokensQuery(sheet: { sessionId: string; cwd: string } | undefined, view: Pick<SessionView, 'host'> | undefined): { project?: string; sessionId?: string } {
  if (!sheet) return {};
  const sessionId = CLAUDE_ID.test(sheet.sessionId) ? sheet.sessionId : undefined;
  if (!sessionId && (view?.host || BOX_PROJECT.test(sheet.cwd))) return {};
  return { project: sheet.cwd, sessionId };
}

/** Tokens used on the open worksheet's project (all its sessions, subagents and workflow agents). */
function ProjectTokensChip() {
  const wb = useWorkbook();
  const sheet = wb.sheets.find((x) => x.sessionId === wb.active);
  const view = useApp((a) => (sheet ? a.sessions.find((x) => x.id === sheet.sessionId) : undefined));
  const q = chipTokensQuery(sheet, view);
  const t = useProjectTokens(q.project, q.sessionId);
  if (!sheet || !t) return null;
  const name = sheet.cwd.split('/').filter(Boolean).pop();
  const fresh = t.project.input + t.project.cacheWrite;
  return (
    <Tooltip relationship="description" content={
      <div style={{ display: 'grid', gap: 2 }}>
        <b>{name}: tokens used, all sessions</b>
        <span>Total {fmtTokens(t.project.total)} · last 24 h {fmtTokens(t.last24h)}</span>
        <span>Output (Claude writing) {fmtTokens(t.project.output)}</span>
        <span>New input {fmtTokens(fresh)} · re-read from cache {fmtTokens(t.project.cacheRead)}</span>
        {t.session && <span>This session {fmtTokens(t.session.total)}</span>}
        <span style={{ opacity: 0.7 }}>{t.sessions} sessions{t.firstAt ? ` since ${new Date(t.firstAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}` : ''}. Cache re-reads count far less against your limits than new tokens.</span>
      </div>
    }>
      <div className={s_tokens} data-testid="project-tokens">
        <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{name} tokens</Text>
        <Text size={300} weight="semibold">{fmtTokens(t.project.total)}</Text>
      </div>
    </Tooltip>
  );
}
const s_tokens = 'cw-proj-tokens';

/**
 * The Windows 11 page chrome: the whole page zoomed by the text size (`--cw-scale` lets heights undo it) and `body.win`.
 * Main and its extra screens (ScreenShell) both use it.
 */
export function useWinChrome(scale: number) {
  useEffect(() => {
    document.documentElement.style.setProperty('zoom', String(scale));
    document.documentElement.style.setProperty('--cw-scale', String(scale));
    document.body.classList.add('win');
    return () => document.body.classList.remove('win');
  }, [scale]);
}

export default function Shell() {
  // The on-screen keyboard takes about 40% of a tablet's page: the page's own bars give it back while it is up.
  // A box in the bars themselves keeps them (renaming a tab).
  const keyboard = useKeyboardUp() && !document.activeElement?.closest('[data-keep-bars]');
  const s = useStyles();
  const route = useNav((n) => n.route);
  const settings = useApp((a) => a.settings);
  const saveSettings = useApp((a) => a.saveSettings);
  const sessions = useApp((a) => a.sessions);
  const accounts = useAccounts();
  const connected = useApp((a) => a.connected);
  const newVersion = useApp((a) => a.newVersion);
  const wb = useWorkbook();
  // Projector layout: while presenting the bar is the slim one and only the worksheet page is drawn.
  const presenting = usePresenting();
  usePresentGuard();
  /** New session; from a handoff it also carries the file and the session that wrote it (parts/handoff.ts FromHandoff). */
  const [showNew, setShowNew] = useState<{ project?: string; folder?: string; prompt?: string; handoff?: string; from?: string; link?: StartLinkOpen; seq?: number } | null>(null);
  const [isFull, setIsFull] = useState(!!document.fullscreenElement);
  const dark = settings?.theme === 'dark';
  const scale = settings?.uiScale && settings.uiScale > 0 ? settings.uiScale : autoScale();
  const installed = window.matchMedia('(display-mode: standalone), (display-mode: window-controls-overlay)').matches;

  useWinChrome(scale);
  // Main's lead of the extra screens: they follow its worksheet tabs, and it reopens them.
  useEffect(() => startScreens(), []);
  useEffect(() => {
    const h = () => setIsFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', h);
    // `home`: "Start the new session" in the Conversation window opens it over Home, where sessions start and end.
    const n = (e: Event) => {
      if (isPresenting()) return; // Projector layout: no New session dialog while presenting
      const d = ((e as CustomEvent).detail ?? {}) as { project?: string; home?: boolean; link?: StartLinkOpen } & Partial<FromHandoff>;
      if (d.home) go({ page: 'home' });
      // A start link (features/start-links) opens the dialog filled in; it starts nothing.
      if (d.link) { setShowNew({ folder: d.link.folder, prompt: d.link.prompt, link: d.link, seq: Date.now() }); return; }
      setShowNew({ project: d.project, ...(d.handoff ? { folder: d.folder, prompt: d.prompt, handoff: d.handoff, from: d.from } : {}) });
    };
    window.addEventListener('cw-new-session', n);
    void useWorkbook.getState().loadTemplates();
    return () => { document.removeEventListener('fullscreenchange', h); window.removeEventListener('cw-new-session', n); };
  }, []);
  // Old routes from 1.x land on their 2.0 homes.
  useEffect(() => { if (['projects', 'history', 'session', 'design', 'files', 'preview'].includes(route.page)) go({ page: route.page === 'session' ? 'sessions' : 'home' }); }, [route.page]);

  // CodeWorks' own test sessions never ask for the owner here (lib/testRuns.ts): not in the needs-you button, nor the Open buttons.
  const showHidden = useApp((a) => a.showHidden);
  const live = useMemo(() => forYou(liveSessions(sessions)), [sessions, showHidden]);
  const needs = needsYou(live);
  const tab: Tab = presenting ? 'sessions' : PAGE_TAB[route.page] ?? 'home';
  // The session a handoff came from, as it was when New session opened (its settings fill the dialog once).
  const newFrom = useMemo(() => (showNew?.from ? sessions.find((x) => x.id === showNew.from) : undefined), [showNew]);
  const sheet = wb.sheets.find((x) => x.sessionId === wb.active);
  const current = sheet ? sessions.find((x) => x.id === sheet.sessionId) : undefined;
  const asking = current?.status === 'needs_input' && !!current.tmux;
  const keys = (k: string[]) => current?.tmux && void api(`/api/sessions/${encodeURIComponent(current.tmux)}/keys`, { body: { keys: k } });
  /**
   * Allow = option 1, but only after reading the real prompt box and confirming option 1 is a "Yes"; on Claude Code's
   * folder-trust question it is "Yes, I trust this folder" (the server re-checks).
   */
  const allow = async () => {
    if (!current?.tmux) return;
    // Only the prompt a Conversation window is showing (here or on an extra screen), and only its "Yes".
    const p = shownPrompt(current.tmux);
    if (!p) { alert('Open the Conversation window to see what Claude is asking, then answer there.'); return; }
    const yes = allowChoice(p);
    if (!yes) { alert('Option 1 is not a "Yes". Answer it in the Conversation window.'); return; }
    try { if (await answerShown(current.tmux, p, yes)) alert('The question changed. Look at it in the Conversation window first.'); } catch (e) { alert((e as Error).message); }
  };
  // Theme and text size: the extra screens (and other CodeWorks windows) read the settings again.
  const saveShared = (patch: Partial<Settings>) => void saveSettings(patch).then(() => publish({ t: 'settings' }));
  const setScale = (v: number) => saveShared({ uiScale: Math.round(Math.min(2, Math.max(0.8, v)) * 100) / 100 });
  const addWin = (view: ViewKind) => { if (!sheet) return; void import('./pages/Workbook').then((m) => m.addWindow(view)); };
  /** A template holds main's layout and what each open extra screen shows of this session. */
  const saveTemplate = async () => {
    if (!sheet) return;
    const name = prompt('Name this layout template:', 'My layout');
    if (!name?.trim()) return;
    await api('/api/layout-templates', { method: 'PUT', body: { name: name.trim(), layout: templateFromScreens(sheet) } });
    await wb.loadTemplates();
  };
  const makeDefault = async (name: string) => { await api('/api/layout-templates', { method: 'PUT', body: { name, makeDefault: true } }); await wb.loadTemplates(); };
  /** Main's part here; each screen part to its screen (open) or its saved row (closed, whose chip then counts again). */
  const applyTemplate = (name: string) => {
    if (sheet) void applyTemplateEverywhere(sheet, wb.templates[name]).catch(() => undefined).then(recountScreens);
  };
  const install = () => {
    const ev = (window as unknown as { __cwInstall?: { prompt: () => Promise<void> } }).__cwInstall;
    if (ev) void ev.prompt(); else alert('In Chrome: click the install icon at the right end of the address bar, or menu ⋮ → Cast, save and share → Install page as app. (Trust the CodeWorks certificate first.)');
  };

  // The ribbon's Continue last says so when there is nothing to continue or the open fails, as a project's row does
  // (Home.tsx ProjectRow's onError): a click that does nothing looks broken.
  const continueLast = async (account?: '1' | '2') => {
    try {
      const r = await lastUsedSession();
      if (!r) { alert('No session you typed in yet. Open or start one and type in it; Continue last comes back to it.'); return; }
      await openOrContinue(r, { ...(account ? { account } : {}), confirmOutside: confirmOutsideRunning });
    } catch (e) { alert(`Couldn't continue: ${(e as Error).message || 'that did not work'}`); }
  };

  // The kinds Add window offers: those of a feature that is off are left out.
  const offeredKinds = useOfferedKinds(VIEW_KINDS_AZ);
  const ribbon = (() => {
    switch (tab) {
      case 'home': return (<>
        <Group label="Sessions">
          <Big icon={<AddCircle24Color />} label="New session" onClick={() => setShowNew({})} />
          <div className={s.smallCol}>
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <Small icon={<Play20Filled style={{ color: '#16a34a' }} />} label="Continue last" title={CONTINUE_LAST_TITLE} onClick={() => void continueLast()} />
              {/* With two Claude accounts: which one it comes back on (the plain button keeps the one it last ran on). */}
              {accounts.length > 1 && (
                <Menu>
                  <MenuTrigger disableButtonEnhancement><button className={s.small} data-testid="continue-last-menu" aria-label="Continue last on another account" title="Choose the Claude account to continue on"><ChevronDown12Regular /></button></MenuTrigger>
                  <MenuPopover><MenuList>
                    {accounts.map((a) => (
                      <MenuItem key={a.id} data-testid={`continue-on-${a.id}`} disabled={!a.loggedIn} onClick={() => void continueLast(a.id)}>
                        Continue on {a.name}{a.loggedIn ? '' : ' · not signed in'}
                      </MenuItem>
                    ))}
                  </MenuList></MenuPopover>
                </Menu>
              )}
            </div>
            <Small icon={<ArrowSync20Regular />} label="Refresh" onClick={() => { void useApp.getState().loadProjects(); window.dispatchEvent(new Event('cw-refresh')); }} />
          </div>
        </Group>
        <Group label="Open">
          {live.filter((x) => x.tmux).slice(0, 4).map((x) => (
            <Small key={x.id} icon={<span style={{ width: 10, height: 10, borderRadius: 5, background: x.host && x.hostDown ? '#94a3b8' : x.status === 'needs_input' ? '#f59e0b' : x.status === 'working' ? '#16a34a' : '#94a3b8', display: 'inline-block' }} />}
              label={sessionLabel(x)} onClick={() => void openSheet({ sessionId: x.id, tmux: x.tmux, cwd: x.cwd })} />
          ))}
          {live.filter((x) => x.tmux).length === 0 && <Text size={200} style={{ color: '#94a3b8', alignSelf: 'center', padding: '0 8px' }}>No sessions running</Text>}
        </Group>
      </>);
      case 'sessions': return (<>
        <Group label="Windows">
          {/* Every kind and the groups: it fits on the screen and scrolls (fitMenu.tsx). */}
          <FitMenu testId="add-window-menu" trigger={
              <button className={s.big} data-tour="add-window" disabled={!sheet}><AppsAddIn24Regular style={{ fontSize: 20, color: '#2563eb' }} /><span>Add window <ChevronDown12Regular /></span></button>}>
            <MenuList>
              {offeredKinds.map((k) => <MenuItem key={k} onClick={() => addWin(k)} icon={<span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: VIEWS[k].color }} />}>{VIEWS[k].label}</MenuItem>)}
              <ShowAllWindows kinds={VIEW_KINDS_AZ} />
              <GroupMenuItems onPick={(key) => { if (sheet) addGroupTo(sheet.sessionId, key); }} />
            </MenuList>
          </FitMenu>
          <div className={s.smallCol}>
            <LayoutPicker sessionId={sheet?.sessionId} />
            <Small icon={<Rename20Regular />} label="Rename tab" disabled={!sheet} title="Or double-click the worksheet tab" onClick={async () => {
              if (!sheet) return; const n = prompt('Name for this session:', current ? bareLabel(current) : ''); if (n !== null) await api(`/api/sessions/${sheet.sessionId}/name`, { method: 'PUT', body: { name: n } });
            }} />
          </div>
        </Group>
        <ScreensGroup />
        <Group label="Layout templates">
          <Big icon={<Save20Regular style={{ color: '#7c3aed' }} />} label="Save as template" disabled={!sheet} onClick={() => void saveTemplate()} />
          <div className={s.smallCol}>
            <Menu>
              <MenuTrigger disableButtonEnhancement><button className={s.small} disabled={!sheet || !Object.keys(wb.templates).length}><LayoutRowTwoSplitBottom20Regular />Apply template <ChevronDown12Regular /></button></MenuTrigger>
              <MenuPopover><MenuList>{Object.keys(wb.templates).map((n) => <MenuItem key={n} onClick={() => applyTemplate(n)}>{n}{wb.defaultName === n ? '  (default)' : ''}</MenuItem>)}</MenuList></MenuPopover>
            </Menu>
            <Menu>
              <MenuTrigger disableButtonEnhancement><button className={s.small} disabled={!Object.keys(wb.templates).length}><Star20Color />Startup default <ChevronDown12Regular /></button></MenuTrigger>
              <MenuPopover><MenuList>{Object.keys(wb.templates).map((n) => <MenuItem key={n} onClick={() => void makeDefault(n)}>{wb.defaultName === n ? '✓ ' : ''}{n}</MenuItem>)}</MenuList></MenuPopover>
            </Menu>
          </div>
        </Group>
        <Group label="Answer Claude">
          <div className={s.smallCol}>
            <Small icon={<Checkmark20Regular style={{ color: '#16a34a' }} />} label="Allow" disabled={!asking} title={'Choose option 1, only if it is a Yes (or "Yes, I trust this folder")'} onClick={() => void allow()} />
            <Small icon={<Dismiss20Regular style={{ color: '#dc2626' }} />} label="Deny" disabled={!asking} title="Cancel the request (Esc)" onClick={() => keys(['Escape'])} />
            <Small icon={<Stop20Regular style={{ color: '#ea580c' }} />} label="Stop Claude" disabled={current?.status !== 'working' || !current?.tmux} title="Interrupt what Claude is doing (Esc). The session keeps running." onClick={() => keys(['Escape'])} />
          </div>
        </Group>
      </>);
      case 'activity': return <Group label="Activity"><Text size={200} style={{ color: '#64748b', padding: '0 8px', whiteSpace: 'nowrap' }}>Live activity of every session, and {BOX} health, side by side.</Text></Group>;
      case 'control': return (
        <Group label="Control"><Small icon={<ArrowSync20Regular />} label="Refresh all" title="Reload every card on this page" onClick={() => window.dispatchEvent(new Event('cw-refresh'))} /></Group>
      );
      case 'settings': return (<>
        <Group label="Settings"><Big icon={<Settings20Color />} label="All settings" onClick={() => go({ page: 'settings' })} /></Group>
        <Group label="App">
          {!installed && <Big icon={<Apps20Color />} label="Install as app" title="Run CodeWorks in its own window, like Excel" onClick={install} />}
          <div className={s.smallCol}>
            <Small icon={isFull ? <FullScreenMinimize20Regular /> : <FullScreenMaximize20Regular />} label={isFull ? 'Exit full screen' : 'Full screen'} onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())} />
          </div>
        </Group>
        <Group label="Menu & page text size">
          <div className={s.smallCol}>
            <Small icon={<TextFontSize20Regular />} label={`Bigger (${Math.round(scale * 100)}%)`} onClick={() => setScale(scale + 0.1)} />
            <Small icon={<TextFontSize20Regular style={{ fontSize: 14 }} />} label="Smaller" onClick={() => setScale(scale - 0.1)} />
            <Small icon={<ArrowReset20Regular />} label="Automatic" onClick={() => saveShared({ uiScale: 0 })} />
          </div>
        </Group>
        <Group label="Theme">
          <div className={s.smallCol}>
            <Small icon={<WeatherSunny20Regular style={{ color: '#f59e0b' }} />} label="Light" onClick={() => saveShared({ theme: 'light' })} />
            <Small icon={<WeatherMoon20Regular style={{ color: '#6366f1' }} />} label="Dark" onClick={() => saveShared({ theme: 'dark' })} />
          </div>
        </Group>
      </>);
      case 'help': return (
        <Group label="Help">
          <div className={s.smallCol}>
            <Small icon={<Rocket20Regular style={{ color: '#ea580c' }} />} label="Start here" title="What CodeWorks is and how to get going" onClick={() => openHelp('start')} />
            <Small icon={<BookLetter20Regular style={{ color: '#2563eb' }} />} label="Glossary" title="Every CodeWorks word, explained" onClick={() => openHelp('glossary')} />
            <Small icon={<TextBulletListLtr20Regular style={{ color: '#7c3aed' }} />} label="Index" title="Everything in Help, A to Z" onClick={() => openHelp('index')} />
          </div>
        </Group>
      );
    }
  })();

  return (
    <FluentProvider theme={dark ? darkTheme : lightTheme} className="win-root">
      <div className={s.root} style={keyboard ? { gridTemplateRows: '1fr' } : undefined}>
        <header className={`${s.bar} cw-titlebar`} data-keep-bars style={keyboard ? { display: 'none' } : undefined}>
          {presenting && <PresentBar />}
          {!presenting && <>
          <Logo size={26} />
          <span className={s.brand}>CodeWorks</span><span className={s.ver}>{VERSION}</span>
          <Tooltip content={connected ? `Connected to ${BOX}` : 'Reconnecting…'} relationship="label">
            <span style={{ width: 9, height: 9, borderRadius: 5, background: connected ? '#22c55e' : '#ef4444', flexShrink: 0 }} />
          </Tooltip>
          <span className={s.sep} />
          <nav style={{ display: 'flex', gap: 2 }} aria-label="Menu">
            {TABS.map((t) => (
              <button key={t.id} className={mergeClasses(s.tab, tab === t.id && s.tabOn)} data-tour={t.id === 'help' ? 'help' : undefined} onClick={() => go({ page: t.id })}>
                {t.label}{t.id === 'sessions' && wb.sheets.length > 0 ? ` (${wb.sheets.length})` : ''}
              </button>
            ))}
          </nav>
          <span className={s.sep} />
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', rowGap: 2, minWidth: 0 }} role="toolbar">{ribbon}</div>
          <span style={{ flex: 1, minWidth: 12 }} />
          {needs.length > 0 && <NeedsYouButton needs={needs} />}
          <ErrorAlerts />
          <VanishAlerts label={sessionLabel} />
          <HearingAlert />
          <TempAlert />
          <AndroidBadge />
          <StuckAlerts label={sessionLabel} open={(x) => { if (x.tmux) void openSheet({ sessionId: x.id, tmux: x.tmux, cwd: x.cwd }); }} />
          <ContextAlerts label={sessionLabel} open={(x) => { if (x.tmux) void openSheet({ sessionId: x.id, tmux: x.tmux, cwd: x.cwd }); }} />
          {newVersion && (
            // The extra screens reload too, so every CodeWorks window runs the new version.
            <Button size="small" appearance="primary" icon={<ArrowSync20Regular />} onClick={() => reloadAll(true)} style={{ flexShrink: 0, background: '#16a34a' }}>New version available · Reload</Button>
          )}
          <Slot name="topbar.item" props={{}} />
          <CreditsWarning />
          <ProjectTokensChip />
          <UsageMeters />
          <ClipboardButton />
          {/* The extra screens stay open and wait for main to come back. */}
          <Tooltip content="Reload CodeWorks (same as Ctrl+R)" relationship="label">
            <Button size="small" appearance="subtle" icon={<ArrowSync20Regular />} onClick={() => reloadAll(false)} />
          </Tooltip>
          <Tooltip content={isFull ? 'Exit full screen' : 'Full screen'} relationship="label">
            <Button size="small" appearance="subtle" icon={isFull ? <FullScreenMinimize20Regular /> : <FullScreenMaximize20Regular />} onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())} />
          </Tooltip>
          <Tooltip content="Sign out" relationship="label">
            <Button size="small" appearance="subtle" icon={<SignOut20Regular />} onClick={() => void api('/api/logout', { method: 'POST' }).finally(() => location.reload())} />
          </Tooltip>
          </>}
        </header>
        <main className={s.content}>
          <Suspense fallback={<div style={{ padding: 40 }}><Spinner label="Loading…" /></div>}>
            {/* Sessions stays mounted in the background so terminals, windows and half-typed messages survive tab switches. */}
            <div className={s.page} style={{ display: tab === 'sessions' ? 'block' : 'none' }}><PageBoundary name="Sessions"><Workbook /></PageBoundary></div>
            {tab === 'home' && <div className={s.page}><PageBoundary name="Home"><Home onNew={(project, from) => setShowNew({ project, ...from })} /></PageBoundary></div>}
            {tab === 'activity' && <div className={s.page}><PageBoundary name="Activity"><ActivityPage /></PageBoundary></div>}
            {tab === 'control' && <div className={s.page}><PageBoundary name="Control"><ControlPage /></PageBoundary></div>}
            {tab === 'settings' && <div className={s.page} style={{ overflow: 'auto' }}><PageBoundary name="Settings"><Wrapped page="settings" params={route.params} /></PageBoundary></div>}
            {tab === 'help' && <div className={s.page}><PageBoundary name="Help"><HelpPage /></PageBoundary></div>}
          </Suspense>
        </main>
      </div>
      {showNew && !presenting && <NewSessionDialog key={showNew.seq ?? 0} initialProject={showNew.project} initialFolder={showNew.folder} initialPrompt={showNew.prompt} initialMode={showNew.link?.mode} fromLink={showNew.link} onClose={() => setShowNew(null)}
        handoff={showNew.handoff} fromSession={newFrom} fromLabel={newFrom ? sessionLabel(newFrom) : undefined} />}
      <ClipboardHistory />
      <MatesConfirmHost />
    </FluentProvider>
  );
}
