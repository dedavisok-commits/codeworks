import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, FluentProvider, Text, makeStyles, tokens } from '@fluentui/react-components';
import { useApp } from '../../store/app';
import { SCREEN } from '../screens/protocol';
import { useNav } from '../nav';
import { useWorkbook } from '../workbook';
import { darkTheme, lightTheme } from '../theme';
import { roleViewNow } from '../windowFilter';
import { placeCard, safeLink, shouldAutoStart, tourSuppressed, useTour, visibleSteps, type Box } from './tour';

/**
 * The first-run tour (window groups contract, section 8): a dimmed page with a cut-out round one real element and a card
 * beside it. Shows by itself once per install (settings' tourDone, saved on the server), the first time the main
 * window's Sessions page has a worksheet; Help › Take the tour plays it again without touching tourDone.
 */

const useStyles = makeStyles({
  // The cut-out is a transparent box whose huge shadow dims everything else; clicks on the dimmed page go nowhere.
  hole: { position: 'fixed', zIndex: 100000, borderRadius: '6px', boxShadow: '0 0 0 9999px rgba(15,23,42,.62)', outline: '2px solid #60a5fa', pointerEvents: 'none', transitionProperty: 'left, top, width, height', transitionDuration: '.15s' },
  block: { position: 'fixed', inset: 0, zIndex: 99999 },
  card: { position: 'fixed', zIndex: 100001, width: '320px', maxWidth: 'calc(100vw / var(--cw-scale, 1) - 16px)', boxSizing: 'border-box', padding: '14px 16px', borderRadius: '10px', background: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground1, boxShadow: tokens.shadow28, ':focus': { outlineStyle: 'none' } },
  title: { fontWeight: 700, fontSize: '16px', margin: '0 0 6px' },
  text: { margin: '0 0 12px', lineHeight: 1.5 },
  foot: { display: 'flex', alignItems: 'center', gap: '6px' },
});

const ZERO: Box = { left: 0, top: 0, width: 0, height: 0 };

export default function Tour() {
  const s = useStyles();
  const settings = useApp((a) => a.settings);
  const page = useNav((n) => n.route.page);
  const sheets = useWorkbook((w) => w.sheets.length);
  const replays = useTour((t) => t.replays);
  // Which showing this is: auto (saves tourDone at the end) or a replay (saves nothing).
  const [run, setRun] = useState<{ auto: boolean; /** The role when the tour started: the steps do not change under the card if the choice changes meanwhile. */ role: string | null } | null>(null);
  const [at, setAt] = useState(0);
  const [, tick] = useState(0);
  const [hole, setHole] = useState<Box>(ZERO);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 8, top: 8 });
  const card = useRef<HTMLDivElement | null>(null);
  const autoTried = useRef(false);
  const seenReplays = useRef(replays);

  // Starts by itself, once per page load; the server's tourDone keeps it from ever showing again.
  useEffect(() => {
    if (run || autoTried.current) return;
    if (shouldAutoStart({ screen: SCREEN, page, sheets, done: settings?.tourDone, loaded: !!settings, suppressed: tourSuppressed() })) { autoTried.current = true; setAt(0); setRun({ auto: true, role: roleViewNow().role }); }
  }, [run, page, sheets, settings]);

  // A replay from Help: go to the Sessions page first so there is something to point at.
  useEffect(() => {
    if (replays === seenReplays.current) return;
    seenReplays.current = replays;
    useNav.getState().go({ page: 'sessions' });
    autoTried.current = true;
    setAt(0);
    setRun({ auto: false, role: roleViewNow().role });
  }, [replays]);

  const finish = useCallback(() => {
    const auto = run?.auto;
    setRun(null);
    if (auto) void useApp.getState().saveSettings({ tourDone: true }).catch(() => undefined);
  }, [run]);

  // The steps that have an element on screen now; looked at again as the page moves, resizes or fills in.
  const steps = run ? visibleSteps(document, run.role) : [];
  const idx = Math.min(at, Math.max(steps.length - 1, 0));
  const cur = steps[idx];
  const measure = useCallback(() => {
    if (!run) return;
    const el = visibleSteps(document, run.role)[idx]?.el;
    if (!el) { tick((n) => n + 1); return; }
    // The page is zoomed by the text size (html { zoom }, Shell.tsx): rectangles come back in screen pixels, but the
    // fixed hole and card are laid out in the zoomed page's own pixels, so everything is divided by the zoom.
    const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    const b = el.getBoundingClientRect();
    const r = { left: b.left / z, top: b.top / z, width: b.width / z, height: b.height / z };
    const pad = 4;
    setHole({ left: r.left - pad, top: r.top - pad, width: r.width + pad * 2, height: r.height + pad * 2 });
    const c = card.current?.getBoundingClientRect();
    setPos(placeCard(r, { width: c ? c.width / z : 320, height: c ? c.height / z : 160 }, { width: window.innerWidth / z, height: window.innerHeight / z }));
  }, [run, idx]);
  useLayoutEffect(measure, [measure, cur?.step.id, steps.length]);
  useEffect(() => {
    if (!run) return;
    const t = setInterval(measure, 400);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => { clearInterval(t); window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true); };
  }, [run, measure]);

  // Nothing on screen to point at: the tour is over (a replay on an empty page, a screen without these parts).
  useEffect(() => { if (run && steps.length === 0) finish(); }, [run, steps.length, finish]);

  // Focus goes to the card at each step; Esc skips; Tab stays on the card.
  useEffect(() => { if (run) card.current?.focus(); }, [run, cur?.step.id]);
  useEffect(() => {
    if (!run) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(); return; }
      if (e.key === 'Tab' && card.current) {
        const f = Array.from(card.current.querySelectorAll<HTMLElement>('button:not([disabled]), a[href]'));
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1], a = document.activeElement;
        if (!card.current.contains(a)) { e.preventDefault(); first.focus(); }
        else if (e.shiftKey && (a === first || a === card.current)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && a === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [run, finish]);

  if (!run || !cur) return null;
  const last = idx >= steps.length - 1;
  // Mounted beside the shell, not inside its provider, so it brings the theme (its colours) itself.
  return (
    <FluentProvider theme={settings?.theme === 'dark' ? darkTheme : lightTheme} style={{ display: 'contents' }}>
      <div className={s.block} data-testid="tour-block" />
      <div className={s.hole} style={hole} aria-hidden data-testid="tour-hole" />
      <div ref={card} className={s.card} style={pos} role="dialog" aria-modal="true" aria-labelledby="cw-tour-title" aria-describedby="cw-tour-text" tabIndex={-1} data-testid="tour">
        <h2 id="cw-tour-title" className={s.title}>{cur.step.title}</h2>
        <p id="cw-tour-text" className={s.text}>{cur.step.text}</p>
        {(() => {
          const link = safeLink(cur.step.link);
          // An outside page: new tab, no opener and no referrer (the address of this server, a project's name, never leaves with the click).
          return link ? <p className={s.text} data-testid="tour-link">{link.lead} <a href={link.href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{link.label}{' '}<span aria-hidden="true">↗</span><span style={{ position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 }}>(opens in a new tab)</span></a></p> : null;
        })()}
        <div className={s.foot}>
          <Text size={200} style={{ color: tokens.colorNeutralForeground3, flex: 1 }}>Step {idx + 1} of {steps.length}</Text>
          <Button size="small" appearance="subtle" onClick={finish}>Skip tour</Button>
          <Button size="small" disabled={idx === 0} onClick={() => setAt(idx - 1)}>Back</Button>
          <Button size="small" appearance="primary" onClick={() => (last ? finish() : setAt(idx + 1))}>{last ? 'Finish' : 'Next'}</Button>
        </div>
      </div>
    </FluentProvider>
  );
}
