import { useEffect, useState } from 'react';
import { Tooltip, makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import { WindowNew24Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { emptyLayout, normalizeLayout, useWorkbook } from '../workbook';
import { winsOf } from '../docking';
import { EXTRA, freeScreen, openScreen, screenName, useScreens, type Extra } from './index';

/**
 * Main's "Screens" group in the Sessions ribbon. Add screen opens the next extra
 * screen: another CodeWorks window, for more of this session's windows on another monitor. A chip per screen says how
 * it is: open, opening, blocked by the browser (a click opens it), or closed with windows of this project still on it
 * (a click brings it back with them).
 */

const useStyles = makeStyles({
  // The same look as the ribbon's other groups and big buttons (Shell.tsx).
  group: { display: 'flex', alignItems: 'center', gap: '4px', paddingLeft: '6px', marginLeft: '2px', borderLeft: `1px solid ${tokens.colorNeutralStroke2}`, flexShrink: 0 },
  big: {
    display: 'flex', alignItems: 'center', gap: '6px', padding: '4px 9px', border: 'none', background: 'transparent', borderRadius: '6px', cursor: 'pointer',
    color: tokens.colorNeutralForeground1, fontFamily: 'inherit', fontSize: '13px', whiteSpace: 'nowrap', fontWeight: 600,
    ':hover': { background: tokens.colorBrandBackground2Hover }, ':disabled': { color: '#94a3b8', cursor: 'default', background: 'transparent', opacity: .6 },
  },
  chip: {
    display: 'inline-flex', alignItems: 'center', padding: '1px 9px', borderRadius: '999px', fontSize: '12px', lineHeight: '18px', whiteSpace: 'nowrap',
    fontFamily: 'inherit', border: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground3, color: tokens.colorNeutralForeground2,
  },
  click: { cursor: 'pointer', color: tokens.colorNeutralForeground1, ':hover': { background: tokens.colorBrandBackground2Hover } },
  blocked: { background: '#fef3c7', color: '#92400e', border: '1px solid #f59e0b', ':hover': { background: '#fde68a' } },
});

const NOT_OWNER = 'Another CodeWorks window in this browser has the screens';
const ALL_OPEN = 'Screen 2 and Screen 3 are both open';
const BLOCKED = "The browser blocked the window. Click to open it. To have screens come back by themselves, allow pop-ups for CodeWorks in the browser's site settings.";
/** A screen that just closed sends its last change as its page goes: count again after this. */
const RECOUNT_MS = 1_500;

const recounters = new Set<() => void>();
/** Count the windows parked on closed screens again (a template just wrote their rows). */
export function recountScreens() {
  for (const f of recounters) f();
}

const windows = (k: number) => `${k} window${k === 1 ? '' : 's'}`;

export default function ScreensGroup() {
  const s = useStyles();
  const { supported, isOwner, entries, opening, blocked } = useScreens();
  const sheet = useWorkbook((w) => w.sheets.find((x) => x.sessionId === w.active) ?? w.sheets[0]);
  // The project whose rows the chips count. An interview's screens start empty and are never saved: nothing to count.
  const folder = sheet && !sheet.ownLayout ? sheet.cwd : null;
  const openNow = EXTRA.filter((n) => !!entries[n]).join(',');
  const [counts, setCounts] = useState<{ folder: string; of: Partial<Record<Extra, number>> } | null>(null);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    const f = () => setAsked((x) => x + 1);
    recounters.add(f);
    return () => { recounters.delete(f); };
  }, []);
  // Windows each screen's row holds for this project: again when the project or the open screens change.
  useEffect(() => {
    if (!supported || !isOwner || !folder) return;
    let live = true;
    const load = () => void api<{ screens?: Record<string, unknown> }>(`/api/layouts?folder=${encodeURIComponent(folder)}`).then((r) => {
      if (!live) return;
      const of: Partial<Record<Extra, number>> = {};
      for (const n of EXTRA) of[n] = winsOf(normalizeLayout(r.screens?.[n]) ?? emptyLayout()).length;
      setCounts({ folder, of });
    }).catch(() => undefined);
    load();
    const again = setTimeout(load, RECOUNT_MS);
    return () => { live = false; clearTimeout(again); };
  }, [supported, isOwner, folder, openNow, asked]);

  // A phone or tablet, or a browser without what screens need: no screen buttons at all.
  if (!supported) return null;
  const why = !isOwner ? NOT_OWNER : freeScreen() === null ? ALL_OPEN : null;
  const parked = (n: Extra) => (folder && counts?.folder === folder ? counts.of[n] ?? 0 : 0);

  const chip = (n: Extra) => {
    const name = screenName(n);
    const id = `screen-chip-${n}`;
    if (entries[n]) {
      return <Tooltip key={n} content={`${name} is open in its own window. A window's menu › Move to puts windows there.`} relationship="description"><span className={s.chip} data-testid={id}>{name} · open</span></Tooltip>;
    }
    if (opening[n]) return <span key={n} className={s.chip} data-testid={id}>{name} · opening…</span>;
    if (blocked.includes(n)) {
      return <Tooltip key={n} content={BLOCKED} relationship="description"><button className={mergeClasses(s.chip, s.click, s.blocked)} data-testid={id} onClick={() => openScreen(n)}>{name} · reopen</button></Tooltip>;
    }
    const k = parked(n);
    if (!k) return null;
    return (
      <Tooltip key={n} content={`${name} is closed. Click to open it with its ${windows(k)} for this project.`} relationship="description">
        <button className={mergeClasses(s.chip, s.click)} data-testid={id} onClick={() => openScreen(n)}>{name} · {windows(k)}</button>
      </Tooltip>
    );
  };

  return (
    <div className={s.group} role="group" aria-label="Screens">
      {/* openScreen opens the window inside the click: the browser allows a pop-up only then. */}
      <Tooltip content={why ?? "Open another CodeWorks window for more of this session's windows, to put on another monitor"} relationship="description">
        <button className={s.big} data-testid="add-screen" disabled={!!why} onClick={() => openScreen()}>
          <WindowNew24Regular style={{ fontSize: 20, color: '#0891b2' }} /><span>Add screen</span>
        </button>
      </Tooltip>
      {isOwner && EXTRA.map(chip)}
    </div>
  );
}
