/**
 * Reading the phone's screen dump (`uiautomator dump`), by hand and without a regex over long text: one pass with
 * indexOf over the dump cut to a fixed size, and a small attribute reader over each node's own tag (cut at 4000
 * characters). The text of the screen is data from the phone and is never run.
 */

export const MAX_DUMP = 1_500_000;
export interface UiNode { text: string; desc: string; id: string; bounds: [number, number, number, number] | null; clickable: boolean }

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
const unescapeXml = (s: string) => s.replace(/&(?:amp|lt|gt|quot|apos);/g, (m) => ENTITIES[m] ?? m).replace(/&#(\d{1,6});/g, (_, n) => { const c = Number(n); return c > 31 && c < 0x10ffff ? String.fromCodePoint(c) : ' '; });

/** The attributes of one tag as written: name="value" pairs, in one pass. */
function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  while (i < tag.length) {
    const eq = tag.indexOf('="', i);
    if (eq < 0) break;
    let s = eq;
    while (s > i && /[\w-]/.test(tag[s - 1])) s--;
    const end = tag.indexOf('"', eq + 2);
    if (end < 0) break;
    out[tag.slice(s, eq)] = tag.slice(eq + 2, end);
    i = end + 1;
  }
  return out;
}

export function parseBounds(b: string | undefined): [number, number, number, number] | null {
  const m = /^\[(\d{1,5}),(\d{1,5})\]\[(\d{1,5}),(\d{1,5})\]$/.exec(b ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] : null;
}

/** The nodes of a dump (at most 3000). Returns null when the text holds no hierarchy at all (the phone did not answer with one). */
export function parseDump(raw: string): UiNode[] | null {
  const xml = raw.length > MAX_DUMP ? raw.slice(0, MAX_DUMP) : raw;
  if (xml.indexOf('<hierarchy') < 0) return null;
  const out: UiNode[] = [];
  let i = 0;
  while (out.length < 3000) {
    const s = xml.indexOf('<node ', i);
    if (s < 0) break;
    const e = xml.indexOf('>', s);
    if (e < 0) break;
    const a = attrs(xml.slice(s + 6, Math.min(e, s + 4000)));
    out.push({ text: unescapeXml(a.text ?? ''), desc: unescapeXml(a['content-desc'] ?? ''), id: a['resource-id'] ?? '', bounds: parseBounds(a.bounds), clickable: a.clickable === 'true' });
    i = e + 1;
  }
  return out;
}

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/** The node showing this text: its words or description equal it (ignoring case and spacing) first, else containing it. */
export function findByText(nodes: UiNode[], text: string): UiNode | null {
  const t = norm(text);
  if (!t) return null;
  const shown = nodes.filter((n) => n.bounds && n.bounds[2] > n.bounds[0] && n.bounds[3] > n.bounds[1]);
  return shown.find((n) => norm(n.text) === t || norm(n.desc) === t) ?? shown.find((n) => norm(n.text).includes(t) || norm(n.desc).includes(t)) ?? null;
}

export function findById(nodes: UiNode[], id: string): UiNode | null {
  return nodes.find((n) => n.id === id && n.bounds && n.bounds[2] > n.bounds[0]) ?? null;
}

export function centerOf(n: UiNode): { x: number; y: number } | null {
  return n.bounds ? { x: Math.round((n.bounds[0] + n.bounds[2]) / 2), y: Math.round((n.bounds[1] + n.bounds[3]) / 2) } : null;
}

/** The screen size from `wm size` output ("Physical size: 1080x2400", an override line wins). */
export function parseSize(text: string): { w: number; h: number } | null {
  let found: { w: number; h: number } | null = null;
  for (const line of text.slice(0, 2000).split('\n')) {
    const m = /^(Physical|Override) size: (\d{3,5})x(\d{3,5})\s*$/.exec(line.trim());
    if (m) found = { w: Number(m[2]), h: Number(m[3]) };
  }
  return found;
}
