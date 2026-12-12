/** PLAN.md checklist + STATUS.md parsing. Pure functions. */
export interface PlanItem { text: string; done: boolean; section?: string }
export interface PlanSummary { done: number; total: number; percent: number; items: PlanItem[]; sections: Array<{ name: string; done: number; total: number }> }

export function parsePlan(md: string): PlanSummary {
  const items: PlanItem[] = [];
  let section: string | undefined;
  const sections = new Map<string, { done: number; total: number }>();
  for (const line of md.split(/\r?\n/)) {
    const h = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) { section = h[1].trim(); continue; }
    const m = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    if (!m) continue;
    const done = m[1].toLowerCase() === 'x';
    items.push({ text: m[2].trim(), done, section });
    if (section) {
      const s = sections.get(section) ?? { done: 0, total: 0 };
      s.total++; if (done) s.done++;
      sections.set(section, s);
    }
  }
  const done = items.filter((i) => i.done).length;
  return {
    done, total: items.length, percent: items.length ? Math.round((done / items.length) * 100) : 0, items,
    sections: [...sections.entries()].map(([name, v]) => ({ name, ...v })),
  };
}

/** STATUS.md: up to five "Key: value" lines (Phase, Focus, Blockers...). Unkeyed first line becomes the phase. */
export function parseStatus(md: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = md.split(/\r?\n/).map((l) => l.replace(/^\s*[-*]\s*/, '').trim()).filter((l) => l && !l.startsWith('#'));
  for (const l of lines.slice(0, 10)) {
    const m = /^\**([A-Za-z][\w ]{0,30}?)\**\s*:\s*(.+)$/.exec(l);
    if (m) out[m[1].trim().toLowerCase()] = m[2].trim();
    else if (!out.phase) out.phase = l;
  }
  return out;
}
