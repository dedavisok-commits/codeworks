import { Suspense, useEffect, useState } from 'react';
import {
  FluentProvider, Button, MenuItem, MenuList, MessageBar, MessageBarActions, MessageBarBody, Spinner, Text, Tooltip, makeStyles, tokens,
} from '@fluentui/react-components';
import { AppsAddIn20Regular, ArrowSync20Regular, ChevronDown12Regular, Desktop20Regular, Dismiss16Regular, Dismiss20Regular } from '@fluentui/react-icons';
import { useApp } from '../../store/app';
import { lazyPage } from '../../lib/lazyPage';
import { lightTheme, darkTheme, autoScale, STATUS } from '../theme';
import { sessionLabel, useWinChrome } from '../Shell';
import GroupMenuItems from '../parts/GroupMenuItems';
import { useWorkbook, VIEWS, VIEW_KINDS_AZ, addWindowTo, addGroupTo } from '../workbook';
import { ShowAllWindows } from '../ShowAllWindows';
import { FitMenu } from '../fitMenu';
import Logo from '../parts/Logo';
import LayoutPicker from '../parts/LayoutPicker';
import ClipboardHistory from '../parts/ClipboardHistory';
import MinimizedBar from '../parts/MinimizedBar';
import PageBoundary from '../parts/PageBoundary';
import { useHelpOverlay } from '../../help/open';
import {
  SCREEN, screenName, startScreens, screensSupported, useScreens, closeThisScreen, reloadAll, askWindowPlacement, wmPermission, wasAsked, isExtended,
} from './index';
import { BOX } from '../../lib/box';
import { useOfferedKinds } from '../kindFeature';

/**
 * An extra screen's page (`/?screen=2` or `3`): a slim bar and this screen's windows of the
 * session the main window shows. No worksheet tabs, ribbon or notifications: main keeps those, and this screen follows
 * it. Its own windows are saved for each project as this screen's row.
 */

const Workbook = lazyPage(() => import('../pages/Workbook'));
/** Help over this screen: a window's menu › Help for this window opens it here (a screen has no menu bar). */
const HelpOverlay = lazyPage(() => import('../pages/Help').then((m) => ({ default: m.HelpOverlay })));

const useStyles = makeStyles({
  root: { display: 'flex', flexDirection: 'column', height: ['calc(100vh / var(--cw-scale, 1))', 'calc(100dvh / var(--cw-scale, 1))'], overflow: 'hidden', background: tokens.colorNeutralBackground3, color: tokens.colorNeutralForeground1 },
  // Main's title bar, slimmer (Shell.tsx).
  bar: {
    display: 'flex', alignItems: 'center', gap: '6px', padding: '0 10px', minHeight: '38px', flexShrink: 0, background: tokens.colorNeutralBackground1, borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
    boxShadow: '0 1px 3px rgba(15,23,42,.06)', position: 'relative', overflowX: 'auto', overflowY: 'hidden',
    '::before': { content: '""', position: 'absolute', left: 0, right: 0, top: 0, height: '3px', background: 'linear-gradient(90deg,#f97316,#ec4899,#7c3aed,#2563eb)' },
  },
  pill: { fontSize: '11px', fontWeight: 700, padding: '1px 8px', borderRadius: '999px', background: 'linear-gradient(90deg,#2563eb,#7c3aed)', color: '#fff', whiteSpace: 'nowrap', flexShrink: 0 },
  sep: { width: '1px', alignSelf: 'stretch', margin: '8px 4px', background: tokens.colorNeutralStroke2, flexShrink: 0 },
  session: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 600, whiteSpace: 'nowrap' },
  dot: { width: '10px', height: '10px', borderRadius: '50%', flexShrink: 0 },
  btn: {
    display: 'flex', alignItems: 'center', gap: '5px', padding: '4px 8px', border: 'none', background: 'transparent', borderRadius: '6px', cursor: 'pointer',
    color: tokens.colorNeutralForeground1, fontFamily: 'inherit', fontSize: '13px', whiteSpace: 'nowrap',
    ':hover': { background: tokens.colorBrandBackground2Hover }, ':disabled': { color: '#94a3b8', cursor: 'default', background: 'transparent', opacity: .6 },
  },
  tip: { flexShrink: 0, borderRadius: 0 },
  content: { flex: 1, minHeight: 0, overflow: 'hidden', position: 'relative' },
  cover: { position: 'absolute', inset: 0, zIndex: 100, display: 'grid', placeItems: 'center', padding: '24px', background: 'rgba(15,23,42,.55)' },
  card: { maxWidth: '560px', padding: '20px 24px', borderRadius: '10px', background: tokens.colorNeutralBackground1, boxShadow: tokens.shadow28, textAlign: 'center' },
});

type Permission = Awaited<ReturnType<typeof wmPermission>>;
/** `screen.isExtended` changes when a monitor is plugged in or out (Window Management API; types kept local). */
const screenEvents = () => screen as unknown as Partial<Pick<EventTarget, 'addEventListener' | 'removeEventListener'>>;

export default function ScreenShell() {
  const offeredKinds = useOfferedKinds(VIEW_KINDS_AZ);
  const s = useStyles();
  const settings = useApp((a) => a.settings);
  const connected = useApp((a) => a.connected);
  const newVersion = useApp((a) => a.newVersion);
  const sessions = useApp((a) => a.sessions);
  const sheet = useWorkbook((w) => w.sheets.find((x) => x.sessionId === w.active) ?? w.sheets[0]);
  const mainGone = useScreens((x) => x.mainGone);
  // Main is presenting: nothing of this screen is drawn, not even the session's name.
  const mainPresents = useScreens((x) => !!x.follow?.present);
  const helpOpen = useHelpOverlay((x) => !!x.place);
  const duplicate = useScreens((x) => x.duplicate);
  const [supported] = useState(screensSupported);
  const dark = settings?.theme === 'dark';
  const scale = settings?.uiScale && settings.uiScale > 0 ? settings.uiScale : autoScale();
  const name = screenName(SCREEN);

  useWinChrome(scale);
  // This screen's part: follow main, keep its lock, remember where it is.
  useEffect(() => startScreens(), []);

  const session = sheet ? sessions.find((x) => x.id === sheet.sessionId) : undefined;
  const label = session ? sessionLabel(session) : sheet ? sheet.sessionId.slice(0, 8) : null;
  useEffect(() => { document.title = label && !mainPresents ? `CodeWorks · ${name} · ${label}` : `CodeWorks · ${name}`; }, [name, label, mainPresents]);

  // "Remember this monitor": with more than one monitor, until the browser was asked once (it asks only on a click).
  const [permission, setPermission] = useState<Permission | null>(null);
  const [asked, setAsked] = useState(wasAsked);
  const [extended, setExtended] = useState(isExtended);
  const [tipClosed, setTipClosed] = useState(false);
  useEffect(() => {
    let live = true;
    void wmPermission().then((p) => { if (live) setPermission(p); });
    const onChange = () => setExtended(isExtended());
    screenEvents().addEventListener?.('change', onChange);
    return () => { live = false; screenEvents().removeEventListener?.('change', onChange); };
  }, []);
  const canRemember = supported && extended && permission === 'prompt' && !asked;
  const remember = () => {
    setAsked(true);
    void askWindowPlacement().then(() => wmPermission()).then(setPermission);
  };

  const cover = !supported ? { id: 'screen-unsupported', text: 'Screens need Chrome or Edge on a computer.' }
    : duplicate ? { id: 'screen-duplicate', text: `${name} is already open in another window.` }
    : mainGone ? { id: 'screen-main-gone', text: 'The main CodeWorks window is closed. This screen closes in a few seconds unless it comes back.' }
    : null;

  if (mainPresents) {
    return (
      <FluentProvider theme={dark ? darkTheme : lightTheme} className="win-root">
        <div className={s.root}>
          <main className={s.content}>
            <div className={s.cover}><div className={s.card} role="status" data-testid="screen-presenting"><Text size={400} weight="semibold">The main window is presenting. This screen stays blank until it stops.</Text></div></div>
          </main>
        </div>
      </FluentProvider>
    );
  }

  return (
    <FluentProvider theme={dark ? darkTheme : lightTheme} className="win-root">
      <div className={s.root}>
        <header className={`${s.bar} cw-titlebar`} data-testid="screen-bar">
          <Logo size={20} />
          <span className={s.pill} data-testid="screen-name">{name}</span>
          <Tooltip content={connected ? `Connected to ${BOX}` : 'Reconnecting…'} relationship="label">
            <span style={{ width: 9, height: 9, borderRadius: 5, background: connected ? '#22c55e' : '#ef4444', flexShrink: 0 }} />
          </Tooltip>
          <span className={s.sep} />
          <span className={s.session} data-testid="screen-session">
            {sheet && <span className={s.dot} style={{ background: STATUS[session?.status ?? 'done'].dot }} />}
            {label ?? 'No session'}
          </span>
          <span className={s.sep} />
          {/* Every kind and the groups: it fits on the screen and scrolls (fitMenu.tsx). */}
          <FitMenu testId="add-window-menu" trigger={
              <button className={s.btn} disabled={!sheet}><AppsAddIn20Regular style={{ color: '#2563eb' }} />Add window <ChevronDown12Regular /></button>}>
            <MenuList>
              {offeredKinds.map((k) => (
                <MenuItem key={k} onClick={() => { if (sheet) addWindowTo(sheet.sessionId, k); }} icon={<span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: VIEWS[k].color }} />}>{VIEWS[k].label}</MenuItem>
              ))}
              <ShowAllWindows kinds={VIEW_KINDS_AZ} />
              <GroupMenuItems onPick={(key) => { if (sheet) addGroupTo(sheet.sessionId, key); }} />
            </MenuList>
          </FitMenu>
          <LayoutPicker sessionId={sheet?.sessionId} />
          {canRemember && (
            <Tooltip content="Lets CodeWorks put this screen back on this monitor after a restart (your browser asks once)" relationship="description">
              <button className={s.btn} onClick={remember} data-testid="screen-remember"><Desktop20Regular style={{ color: '#0891b2' }} />Remember this monitor</button>
            </Tooltip>
          )}
          <span style={{ flex: 1, minWidth: 12 }} />
          {/* This screen's minimized windows (Windows 11 windows): a chip brings one back. */}
          <MinimizedBar sessionId={sheet?.sessionId} />
          {newVersion && (
            <Button size="small" appearance="primary" icon={<ArrowSync20Regular />} onClick={() => reloadAll(true)} style={{ flexShrink: 0, background: '#16a34a' }}>New version · Reload</Button>
          )}
          {/* This screen only: main and any other screen stay as they are. */}
          <Tooltip content={`Reload ${name}`} relationship="label">
            <Button size="small" appearance="subtle" icon={<ArrowSync20Regular />} onClick={() => reloadAll(false)} />
          </Tooltip>
          <Tooltip content="Close this screen. Its windows stay saved for this project: its chip in the main window's Screens group brings them back." relationship="description">
            <Button size="small" appearance="subtle" icon={<Dismiss20Regular />} aria-label="Close screen" onClick={() => closeThisScreen()}>Close screen</Button>
          </Tooltip>
        </header>
        {canRemember && !tipClosed && (
          <MessageBar intent="info" className={s.tip} data-testid="screen-tip">
            <MessageBarBody>Drag this window to the monitor you want, then click Remember this monitor so CodeWorks can put it back there after a restart (your browser asks once).</MessageBarBody>
            <MessageBarActions containerAction={<Button appearance="transparent" size="small" aria-label="Hide this tip" icon={<Dismiss16Regular />} onClick={() => setTipClosed(true)} />} />
          </MessageBar>
        )}
        <main className={s.content}>
          <Suspense fallback={<div style={{ padding: 40 }}><Spinner label="Loading…" /></div>}>
            <PageBoundary name={name}><Workbook mode="screen" /></PageBoundary>
          </Suspense>
          {helpOpen && <Suspense fallback={null}><PageBoundary name="Help"><HelpOverlay /></PageBoundary></Suspense>}
          {cover && (
            <div className={s.cover}>
              <div className={s.card} role="alert" data-testid={cover.id}><Text size={400} weight="semibold">{cover.text}</Text></div>
            </div>
          )}
        </main>
      </div>
      <ClipboardHistory />
    </FluentProvider>
  );
}
