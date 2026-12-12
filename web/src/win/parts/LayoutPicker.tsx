import { useEffect, useRef, useState } from 'react';
import { Button, Popover, PopoverSurface, PopoverTrigger, Text, tokens } from '@fluentui/react-components';
import { Grid20Regular, ChevronDown12Regular, ArrowReset20Regular } from '@fluentui/react-icons';
import { useWorkbook, classicLayout, defaultLayout, newWin } from '../workbook';
import { useRoleView } from '../windowFilter';
import { gridLayout, gridShape } from '../docking';
import { SCREEN, viewsElsewhere } from '../screens';

/**
 * A column of numbers you scroll (wheel, drag the list, or click) to pick one; the choice sits in the middle band.
 * Scrolling picks the number the wheel comes to rest on (120 ms after the last scroll); a click picks its number and wins
 * over a scroll still settling: it cancels that settle and turns the wheel back to the clicked number, even when that
 * number was already the choice (the click on "3" after a scroll had left the wheel on another number used to be undone
 * 120 ms later by the settle, so the picker showed the scrolled-to number instead).
 */
function Wheel({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const ROW = 40;
  const nums = Array.from({ length: max - min + 1 }, (_, i) => min + i);
  /** The choice now, for a settle that fires after later renders. */
  const current = useRef(value);
  current.current = value;
  const centre = (n: number) => ref.current?.scrollTo({ top: (n - min) * ROW, behavior: 'smooth' });
  // Keep the chosen number centred.
  useEffect(() => { centre(value); }, [value, min]);
  const settle = useRef<ReturnType<typeof setTimeout>>();
  const pick = (n: number) => { clearTimeout(settle.current); onChange(n); centre(n); };
  return (
    <div style={{ display: 'grid', gap: 6, justifyItems: 'center' }}>
      <Text weight="semibold">{label}</Text>
      <div style={{ position: 'relative', width: 90 }}>
        <div style={{ position: 'absolute', left: 0, right: 0, top: ROW * 2, height: ROW, background: tokens.colorBrandBackground2, borderRadius: 8, pointerEvents: 'none' }} />
        <div ref={ref} role="listbox" aria-label={label} tabIndex={0} data-testid={`wheel-${label.toLowerCase()}`}
          style={{ height: ROW * 5, overflowY: 'auto', scrollSnapType: 'y mandatory', position: 'relative', scrollbarWidth: 'none' }}
          onKeyDown={(e) => { if (e.key === 'ArrowUp') { e.preventDefault(); pick(Math.max(min, value - 1)); } if (e.key === 'ArrowDown') { e.preventDefault(); pick(Math.min(max, value + 1)); } }}
          onScroll={(e) => {
            const top = e.currentTarget.scrollTop;
            clearTimeout(settle.current);
            settle.current = setTimeout(() => { const n = Math.min(max, Math.max(min, min + Math.round(top / ROW))); if (n !== current.current) onChange(n); }, 120);
          }}>
          <div style={{ height: ROW * 2 }} />
          {nums.map((n) => (
            <div key={n} role="option" aria-selected={n === value} onClick={() => pick(n)}
              style={{ height: ROW, display: 'grid', placeItems: 'center', scrollSnapAlign: 'center', cursor: 'pointer', fontSize: n === value ? 24 : 17, fontWeight: n === value ? 700 : 400, color: n === value ? tokens.colorBrandForeground1 : tokens.colorNeutralForeground3, position: 'relative' }}>
              {n}
            </div>
          ))}
          <div style={{ height: ROW * 2 }} />
        </div>
      </div>
    </div>
  );
}

/**
 * Sessions ribbon (and a screen's bar): pick the worksheet's grid (columns × rows) by scrolling, see it, apply it. Empty
 * cells don't get windows this session already shows on another screen.
 */
export default function LayoutPicker({ sessionId }: { sessionId?: string }) {
  const sheet = useWorkbook((w) => w.sheets.find((x) => x.sessionId === sessionId));
  const update = useWorkbook((w) => w.update);
  const [open, setOpen] = useState(false);
  const guide = useRoleView().layout === 'guide'; // the "Guide me" role's starting layout stands in for the standard one
  const [cols, setCols] = useState(4);
  const [rows, setRows] = useState(2);
  const apply = () => { if (sessionId) update(sessionId, (l) => gridLayout(l, cols, rows, newWin, viewsElsewhere(sessionId))); setOpen(false); };
  return (
    <Popover open={open} onOpenChange={(_, d) => { setOpen(d.open); if (d.open && sheet) { const g = gridShape(sheet.layout); setCols(g.cols); setRows(g.rows); } }} positioning="below-start">
      <PopoverTrigger disableButtonEnhancement>
        <Button appearance="subtle" size="small" disabled={!sheet} icon={<Grid20Regular style={{ color: '#0891b2' }} />} aria-label="Layout">
          Layout <ChevronDown12Regular />
        </Button>
      </PopoverTrigger>
      <PopoverSurface style={{ padding: 16 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'auto auto 220px', gap: 22, alignItems: 'center' }}>
          <Wheel label="Columns" value={cols} min={1} max={8} onChange={setCols} />
          <Wheel label="Rows" value={rows} min={1} max={6} onChange={setRows} />
          <div style={{ display: 'grid', gap: 10 }}>
            {/* Live preview of the grid. */}
            <div data-testid="layout-preview" style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, 1fr)`, gridTemplateRows: `repeat(${rows}, 1fr)`, gap: 3, height: 130, padding: 4, background: tokens.colorNeutralBackground3, borderRadius: 6 }}>
              {Array.from({ length: cols * rows }, (_, i) => <div key={i} style={{ background: tokens.colorBrandBackground, opacity: 0.75, borderRadius: 3 }} />)}
            </div>
            <Text align="center" weight="semibold">{cols} × {rows} = {cols * rows} windows</Text>
            <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>Your windows fill the cells in order (a window group fills one cell with its tabs); extras float so nothing is lost.</Text>
            <Button appearance="primary" onClick={apply}>Apply {cols} × {rows}</Button>
            {/* The standard layout (window groups) and the classic 4 × 2 from before them are main's: a screen starts empty
                (the owner's answer). */}
            {SCREEN === 1 && <>
              <Button size="small" icon={<ArrowReset20Regular />} onClick={() => { if (sessionId) update(sessionId, () => defaultLayout()); setOpen(false); }}>{guide ? 'Reset to the Guide me layout' : 'Reset to standard layout'}</Button>
              <Button size="small" icon={<Grid20Regular />} onClick={() => { if (sessionId) update(sessionId, () => classicLayout()); setOpen(false); }}>Classic 4 × 2</Button>
            </>}
          </div>
        </div>
      </PopoverSurface>
    </Popover>
  );
}
