import { Tooltip, makeStyles, tokens } from '@fluentui/react-components';
import { useWorkbook, viewInfo, type Win } from '../workbook';
import { floatsOf, frontOf, isGroup, membersOf, type Float } from '../docking';
import { GROUPS } from '../groups';
import { chipOrder, useWinCtl } from '../winctl';

/**
 * The Minimized bar (Windows 11 windows): one chip per minimized floating window
 * of a worksheet, at the right end of the worksheet tabs bar (main) or of the screen bar (Screen 2/3). A chip brings its
 * window back in front as the active window. Chips are outlined and never flash: they are not worksheet tabs (the
 * `cw-tab` colours stay the tabs' own).
 */

const useStyles = makeStyles({
  // Its chips' width, at most 40 % of the bar it sits in (its chips scroll sideways past that), so the session tabs
  // always keep room. It never shrinks below that: shrinking, a long row of session tabs would take nearly all the
  // room and squeeze the chips out of reach (the tabs scroll in their own box instead).
  bar: { display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0, padding: '0 6px', minWidth: 0, maxWidth: '40%' },
  chips: { display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0, overflowX: 'auto', overflowY: 'hidden', scrollbarWidth: 'thin', alignSelf: 'stretch' },
  divider: { width: '1px', alignSelf: 'stretch', margin: '6px 4px', background: tokens.colorNeutralStroke2, flexShrink: 0 },
  caption: { fontSize: '11px', fontWeight: 600, color: tokens.colorNeutralForeground3, textTransform: 'uppercase', letterSpacing: '.04em', whiteSpace: 'nowrap', marginRight: '2px', flexShrink: 0 },
  chip: {
    display: 'flex', alignItems: 'center', gap: '6px', padding: '2px 10px', height: '24px', borderRadius: '6px', cursor: 'pointer', whiteSpace: 'nowrap',
    border: `1px solid ${tokens.colorNeutralStroke1}`, background: tokens.colorNeutralBackground1, color: tokens.colorNeutralForeground1, fontFamily: 'inherit', fontSize: '12px',
    maxWidth: '220px', overflow: 'hidden', textOverflow: 'ellipsis', flexShrink: 0,
    ':hover': { background: tokens.colorNeutralBackground1Hover, border: `1px solid ${tokens.colorBrandStroke1}` },
    ':focus-visible': { outline: `2px solid ${tokens.colorBrandStroke1}`, outlineOffset: '1px' },
  },
  square: { width: '10px', height: '10px', borderRadius: '3px', flexShrink: 0 },
});

/** A group's name: the ready-made group holding all its kinds (groups.ts), else its front window's name. */
export function groupName(spot: Win): string {
  const kinds = membersOf(spot).map((m) => m.view as string);
  return GROUPS.find((g) => kinds.every((k) => g.kinds.includes(k)))?.label ?? viewInfo(frontOf(spot).view).label;
}

/** What a chip says for a spot: a window's name, or a group's with how many windows it holds. */
export function chipText(spot: Win): { label: string; tip: string } {
  if (!isGroup(spot)) { const l = viewInfo(spot.view).label; return { label: l, tip: `Bring back the ${l} window` }; }
  const n = membersOf(spot).length, l = groupName(spot);
  return { label: `${l} · ${n} windows`, tip: `Bring back the ${l} group (${n} windows)` };
}

/** The Minimized bar of one session's worksheet in this window; nothing while none of its windows is minimized. */
export default function MinimizedBar({ sessionId }: { sessionId?: string }) {
  const s = useStyles();
  const floats = useWorkbook((w) => (sessionId ? w.sheets.find((x) => x.sessionId === sessionId)?.layout : undefined));
  const mins = useWinCtl((x) => (sessionId ? x.mins[sessionId] : undefined));
  if (!sessionId || !floats) return null;
  const minimized = floatsOf(floats).filter((f) => f.min === true);
  if (!minimized.length) return null;
  const byId = new Map<string, Float>(minimized.map((f) => [f.id, f]));
  const order = chipOrder(mins, minimized.map((f) => f.id));
  // Back in front as the active window; the keyboard's focus goes into it (its title bar's first button), since the chip
  // that had it is gone.
  const bringBack = (spot: Float) => {
    useWorkbook.getState().setActiveWin(sessionId, frontOf(spot).id);
    setTimeout(() => document.querySelector<HTMLElement>(`[data-spot="${CSS.escape(spot.id)}"] [data-tab-drop] button`)?.focus(), 0);
  };
  return (
    <div className={s.bar} role="region" aria-label="Minimized windows" data-testid="min-bar">
      <span className={s.divider} />
      <span className={s.caption}>Minimized</span>
      <div className={s.chips} data-testid="min-chips">
      {order.map((id) => {
        const spot = byId.get(id)!;
        const t = chipText(spot);
        return (
          <Tooltip key={id} content={t.tip} relationship="label">
            <button type="button" className={s.chip} data-testid="min-chip" data-spot={id} onClick={() => bringBack(spot)}>
              <span className={s.square} style={{ background: viewInfo(frontOf(spot).view).color }} />
              {t.label}
            </button>
          </Tooltip>
        );
      })}
      </div>
    </div>
  );
}
