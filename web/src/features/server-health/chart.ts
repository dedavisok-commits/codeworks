/** One line of a chart as an SVG path: values 0 to `max` spread across `width`; a null value breaks the line, so a gap in the
 *  readings is drawn as a gap. A lone value between two gaps is a dot (a zero-length segment, drawn with a round cap). */
export function linePath(values: Array<number | null>, width: number, height: number, max = 100): string {
  const n = values.length;
  if (n === 0) return '';
  const x = (i: number) => (n === 1 ? 0 : (i / (n - 1)) * width);
  const y = (v: number) => height - (Math.min(max, Math.max(0, v)) / max) * height;
  const f = (v: number) => Math.round(v * 10) / 10;
  let d = '';
  let open = false;
  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (v === null || !Number.isFinite(v)) { open = false; continue; }
    const lone = (i === 0 || values[i - 1] === null) && (i === n - 1 || values[i + 1] === null);
    d += `${open ? 'L' : 'M'}${f(x(i))},${f(y(v))}${lone ? ' h0.01' : ''}`;
    open = !lone;
  }
  return d;
}

/** How long ago a range began, in words for the card's caption. */
export const RANGE_WORDS = { day: 'the last 24 hours', week: 'the last 7 days', month: 'the last 30 days' } as const;
export type RangeName = keyof typeof RANGE_WORDS;

export interface Point { cpu: number | null; mem: number; swap: number; disks: Record<string, number> }
export interface History { range: RangeName; from: number; to: number; step: number; points: Array<Point | null>; kernelKills: number | null; readings: number }

export function isHistory(v: unknown): v is History {
  const h = v as History | null;
  return !!h && typeof h === 'object' && typeof h.from === 'number' && typeof h.step === 'number' && Array.isArray(h.points) && typeof h.readings === 'number' && h.range in RANGE_WORDS;
}
