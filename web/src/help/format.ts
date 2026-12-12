/**
 * The Help menu's file formats: a topic file
 * (web/src/help/topics/<id>.md, front matter then Markdown), the glossary (web/src/help/glossary.md, a term per `## `
 * heading), the links between them, and what the Help page builds from them (contents, A to Z index, search).
 *
 * Pure: no DOM, React or Node. The Help page, the Vite build (which screenshots to ship) and scripts/help-check.ts all
 * read the files through this one module, so what the check accepts is exactly what the page shows: the page renders
 * the blocks mdBlocks makes, and the check finds links and headings in those same blocks.
 */

import { GROUPS, manifestPlace, type HelpGroup } from './manifest.ts';

export type TopicKind = HelpGroup;
export const KINDS: readonly TopicKind[] = ['start', 'window', 'feature'];

/**
 * The front matter's keys, in the order the format lists them. `screenshots`, `edition`, `home-keywords` (search words only
 * the home edition has; edition.ts), `feature` (the topic is a feature's own: it covers that feature's folders only) and
 * `slots` (the screen's slots the topic explains: Help draws "What plugs in here" for them) are the optional ones.
 */
export const TOPIC_KEYS = ['id', 'title', 'kind', 'feature', 'covers', 'slots', 'keywords', 'screenshots', 'edition', 'home-keywords', 'stamp'] as const;
type TopicKey = typeof TOPIC_KEYS[number];
const REQUIRED_KEYS: readonly TopicKey[] = ['id', 'title', 'kind', 'covers', 'keywords', 'stamp'];
/** The sections every topic has, in this order (a check warns about a missing one; Walkthrough is required). */
export const SECTIONS = ['How to open it', 'Walkthrough', 'What each part does', 'Tips and limits', 'Related'] as const;
/** Ids Help itself uses for its own pages: no topic may take them. */
export const RESERVED_IDS = ['glossary', 'index'] as const;
/** At most this many `covers` lines per topic; a folder (`web/src/win/control/`) is one line. */
export const MAX_COVERS = 12;
/** A stamp: the first 12 hex digits of a sha256 (scripts/help-check.ts). */
export const STAMP_RE = /^[0-9a-f]{12}$/;
export const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** A slot's name: `<screen>.<spot>` (web/src/features/types.ts, SlotProps). */
export const SLOT_RE = /^[a-z][A-Za-z]*\.[A-Za-z]+$/;
/** A screenshot's file name in docs/screenshots/ (no folders). */
export const SHOT_RE = /^[\w.-]+\.(?:png|jpe?g|webp|gif)$/i;

export interface ParsedTopic {
  /** From the front matter, else the file's name. */
  id: string;
  /** From the front matter, else the first `# ` heading, else the id. */
  title: string;
  /** From the front matter when it is valid, else 'feature'. */
  kind: TopicKind;
  /** Paths from the repo's top folder: a file, or a folder (ending in `/`: every file in it, tests aside). */
  covers: string[];
  /** `feature: <id>` in the front matter: the topic is that feature's own (null for a topic that isn't). Its covers are only that feature's folders (helpCheck.ts). */
  feature: string | null;
  /** `slots: a.b, c.d`: the slots of the screen this topic explains; Help draws what plugs into them. */
  slots: string[];
  keywords: string[];
  screenshots: string[];
  /** `edition: home` in the front matter: the topic is only about a part the home edition has (edition.ts), so the clean build leaves it out; `edition: clean`: only about the clean edition, so the home build leaves it out. */
  edition: 'home' | 'clean' | null;
  /** '' when empty. */
  stamp: string;
  /** The Markdown after the front matter. */
  body: string;
  /** The body's first line in the file (1-based), for messages. */
  bodyLine: number;
  /** What is wrong with the front matter, in plain words; empty when it is valid. */
  problems: string[];
}

/* ------------------------------------------------------------------ text helpers */

/** The anchor a heading or glossary term gets: lower case, every run of other characters one dash ("To-do & plan" → "to-do-plan"). */
export function slug(text: string): string {
  return plainInline(text).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/** Inline Markdown as plain text: links and images become their text, emphasis and code marks go. */
export function plainInline(md: string): string {
  return md
    .replace(/!\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\\([\\`*_{}[\]()#+\-.!|>])/g, '$1')
    .trim();
}

/** A whole Markdown body as plain text (for search): structure marks go, the words stay. */
export function plainText(md: string): string {
  return md.split('\n').map((l) => plainInline(l
    .replace(/^\s*```.*$/, '')
    .replace(/^\s{0,3}#{1,6}\s+/, '')
    .replace(/^\s*>\s?/, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '')
    .replace(/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*(?::?-+:?\s*)?\|?\s*$/, '')
    .replace(/\|/g, ' '))).filter(Boolean).join('\n');
}

const strip = (v: string) => {
  const t = v.trim();
  return t.length >= 2 && ((t[0] === '"' && t.endsWith('"')) || (t[0] === "'" && t.endsWith("'"))) ? t.slice(1, -1).trim() : t;
};
const commaList = (v: string) => v.split(',').map(strip).filter(Boolean);

/* ------------------------------------------------------------------ Markdown blocks */

/**
 * Where a block's inline text came from: [offset in the text, line in the file] for each source line it was joined
 * from (a paragraph's lines are joined with spaces, as the page shows them). The help check names a link's line with it.
 */
export type LineMarks = Array<[offset: number, line: number]>;
export interface MdListItem { text: string; marks: LineMarks; check: boolean | null; children: MdBlock[] }
/** Help's Markdown, a block at a time: Markdown.tsx shows these, and findLinks/headings read the same ones. */
export type MdBlock =
  | { t: 'h'; level: number; text: string; line: number }
  | { t: 'p'; text: string; marks: LineMarks }
  | { t: 'list'; ordered: boolean; start: number; items: MdListItem[] }
  | { t: 'code'; text: string }
  | { t: 'quote'; blocks: MdBlock[] }
  | { t: 'table'; head: string[]; rows: string[][]; line: number; rowLines: number[]; align: Array<'left' | 'center' | 'right' | null> }
  | { t: 'hr' };

// A closing run of #s needs a space before it (CommonMark): "## Using C#" keeps its #.
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/;
const FENCE = /^\s*```/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const HR = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
// A divider row: one or more dashes per cell, colons for alignment (GFM), so `|---|---|`, `|-|-|` and `| :-- |` all count.
const TABLE_SEP = /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*(?::?-+:?\s*)?\|?\s*$/;
const alignOf = (c: string): 'left' | 'center' | 'right' | null => { const l = c.startsWith(':'), r = c.endsWith(':'); return l && r ? 'center' : r ? 'right' : l ? 'left' : null; };
const indentOf = (l: string) => /^\s*/.exec(l.replace(/\t/g, '  '))![0].length;
const blank = (l: string) => !l.trim();
const cells = (row: string) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
const startsBlock = (l: string, next?: string) => HEADING.test(l) || FENCE.test(l) || ITEM.test(l) || HR.test(l) || /^\s*>/.test(l) || (/^\s*\|/.test(l) && !!next && TABLE_SEP.test(next));

/**
 * Some Markdown as blocks. `firstLine`: the file line its first line is on (for the marks). `join`: what goes between the
 * lines of one paragraph (Help joins them with a space; the Conversation window keeps Claude's line breaks with "\n").
 */
export function mdBlocks(md: string, firstLine = 1, join = ' '): MdBlock[] {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  return parseBlocks(lines, lines.map((_, i) => firstLine + i), join);
}

/** Lines to blocks; `nos[i]` is line i's place in the file. */
function parseBlocks(lines: string[], nos: number[], join = ' '): MdBlock[] {
  const out: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (blank(line)) { i++; continue; }
    if (FENCE.test(line)) {
      const code: string[] = [];
      for (i++; i < lines.length && !FENCE.test(lines[i]); i++) code.push(lines[i]);
      i++;
      out.push({ t: 'code', text: code.join('\n') });
      continue;
    }
    const h = HEADING.exec(line);
    if (h) { out.push({ t: 'h', level: h[1].length, text: h[2], line: nos[i] }); i++; continue; }
    if (HR.test(line)) { out.push({ t: 'hr' }); i++; continue; }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const head = cells(line);
      const align = cells(lines[i + 1]).map(alignOf);
      const at = nos[i];
      const rows: string[][] = [];
      const rowLines: number[] = [];
      for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) { rows.push(cells(lines[i])); rowLines.push(nos[i]); }
      out.push({ t: 'table', head, rows, line: at, rowLines, align });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const inner: string[] = [];
      const innerNos: number[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) { inner.push(lines[i].replace(/^\s*>\s?/, '')); innerNos.push(nos[i]); }
      out.push({ t: 'quote', blocks: parseBlocks(inner, innerNos, join) });
      continue;
    }
    if (ITEM.test(line)) { i = parseList(lines, nos, i, out, join); continue; }
    // A paragraph: its lines joined with spaces, as one piece of text.
    let text = '';
    const marks: LineMarks = [];
    for (; i < lines.length && !blank(lines[i]) && (!marks.length || !startsBlock(lines[i], lines[i + 1])); i++) {
      if (marks.length) text += join;
      marks.push([text.length, nos[i]]);
      // Help joins lines with a space and trims them; the Conversation window (join "\n") keeps each line's indentation.
      text += join === ' ' ? lines[i].trim() : lines[i].trimEnd();
    }
    out.push({ t: 'p', text, marks });
  }
  return out;
}

/** A list starting at line i (its items, and what is indented under each); returns the line after it. */
function parseList(lines: string[], nos: number[], i: number, out: MdBlock[], join = ' '): number {
  const first = ITEM.exec(lines[i])!;
  const base = indentOf(first[1]);
  const ordered = /\d/.test(first[2]);
  const items: MdListItem[] = [];
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]);
    if (!m || indentOf(m[1]) !== base || /\d/.test(m[2]) !== ordered) break;
    const box = /^\[([ xX])\]\s+(.*)$/.exec(m[3]);
    const item: MdListItem = { text: box ? box[2] : m[3], marks: [[0, nos[i]]], check: box ? box[1] !== ' ' : null, children: [] };
    const under: string[] = [];
    const underNos: number[] = [];
    for (i++; i < lines.length; i++) {
      const l = lines[i];
      if (blank(l)) {
        let j = i + 1;
        while (j < lines.length && blank(lines[j])) j++;
        if (j < lines.length && indentOf(lines[j]) > base) { under.push(''); underNos.push(nos[i]); continue; }
        break;
      }
      if (indentOf(l) > base) { under.push(l); underNos.push(nos[i]); continue; }
      // A line that just carries on the item's sentence (no indent, nothing above it in the item yet).
      if (!under.length && !startsBlock(l, lines[i + 1])) { item.marks.push([item.text.length + 1, nos[i]]); item.text += join + l.trim(); continue; }
      break;
    }
    let cut = Infinity;
    for (const l of under) if (!blank(l)) cut = Math.min(cut, indentOf(l));
    item.children = under.length ? parseBlocks(under.map((l) => l.replace(/\t/g, '  ').slice(Number.isFinite(cut) ? cut : 0)), underNos, join) : [];
    items.push(item);
    // Blank lines between items keep the list going.
    let j = i;
    while (j < lines.length && blank(lines[j])) j++;
    const next = j < lines.length ? ITEM.exec(lines[j]) : null;
    if (next && indentOf(next[1]) === base && /\d/.test(next[2]) === ordered) i = j; else break;
  }
  out.push({ t: 'list', ordered, start: ordered ? parseInt(first[2], 10) || 1 : 1, items });
  return i;
}

/**
 * Inline Markdown, one piece per match: 1 an escaped character; 2-3 code; 4-5 a picture (words, address); 6-7 a link
 * (words, address; an address may hold balanced brackets); 8 bold; 9 italics. Markdown.tsx shows them; findLinks reads them.
 */
export const INLINE = /\\([\\`*_{}[\]()#+\-.!|>])|(`+)([\s\S]*?[^`])\2(?!`)|!\[([^\]]*)\]\(\s*((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"]*")?\s*\)|\[([^\]]+)\]\(\s*((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"]*")?\s*\)|\*\*(.+?)\*\*|\*([^*\s](?:[^*]*[^*\s])?)\*/g;

/* ------------------------------------------------------------------ topics */

/**
 * Split a file into its front matter lines and its body. The front matter is everything between a first line that is
 * exactly `---` and the next line that is exactly `---`. Returns null front matter when the file doesn't start that way.
 */
export function splitFrontMatter(text: string): { front: string[] | null; body: string; bodyLine: number; problem?: string } {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  if (lines[0]?.trim() !== '---') return { front: null, body: lines.join('\n'), bodyLine: 1, problem: 'it doesn\'t start with a "---" line (the front matter)' };
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (end < 0) return { front: null, body: '', bodyLine: lines.length + 1, problem: 'the front matter has no closing "---" line' };
  return { front: lines.slice(1, end), body: lines.slice(end + 1).join('\n'), bodyLine: end + 2 };
}

/**
 * Read a topic file. Never throws: whatever is wrong goes into `problems`, and the rest is
 * read as far as it can be, so the Help page still shows a topic with a slip in its front matter.
 * `fileId`: the file's name without `.md`.
 */
export function parseTopic(text: string, fileId = ''): ParsedTopic {
  const problems: string[] = [];
  const split = splitFrontMatter(text);
  if (split.problem) problems.push(split.problem);
  const values: Partial<Record<TopicKey, string>> = {};
  const lists: Partial<Record<TopicKey, string[]>> = {};
  let listKey: TopicKey | null = null;
  (split.front ?? []).forEach((raw, i) => {
    const n = i + 2; // the line's number in the file
    if (!raw.trim()) return;
    const item = /^\s*-(?:\s+(.*)|\s*)$/.exec(raw); // "  - path" (YAML also allows it unindented)
    if (item) {
      if (listKey === 'covers') { const v = strip(item[1] ?? ''); if (v) (lists.covers ??= []).push(v); else problems.push(`line ${n}: an empty "-" line under covers`); }
      else problems.push(`line ${n}: "${raw.trim()}" is a list line, but only covers is a list`);
      return;
    }
    const kv = /^([A-Za-z][\w-]*)\s*:(.*)$/.exec(raw);
    if (!kv || /^\s/.test(raw)) { problems.push(`line ${n}: "${raw.trim()}" isn't "key: value"`); listKey = null; return; }
    const key = kv[1] as TopicKey;
    listKey = key;
    if (!(TOPIC_KEYS as readonly string[]).includes(key)) { problems.push(`line ${n}: unknown key "${kv[1]}" (the keys are ${TOPIC_KEYS.join(', ')})`); listKey = null; return; }
    if (key in values) { problems.push(`line ${n}: "${key}" is there twice`); return; }
    values[key] = kv[2].trim();
    if (key === 'covers' && values.covers) problems.push(`line ${n}: covers is a list: one "  - path" line for each file or folder, under "covers:"`);
  });

  if (split.front) for (const k of REQUIRED_KEYS) if (!(k in values)) problems.push(`"${k}:" is missing`);

  const id = strip(values.id ?? '') || fileId;
  if (values.id !== undefined && !ID_RE.test(strip(values.id))) problems.push(`id "${strip(values.id)}" must be lower-case letters, digits and dashes`);
  else if (values.id !== undefined && fileId && strip(values.id) !== fileId) problems.push(`id "${strip(values.id)}" doesn't match the file's name (${fileId}.md)`);
  if (values.title !== undefined && !strip(values.title)) problems.push('title is empty');
  const kindRaw = strip(values.kind ?? '');
  const kindOk = (KINDS as readonly string[]).includes(kindRaw);
  if (values.kind !== undefined && !kindOk) problems.push(`kind "${kindRaw}" must be one of ${KINDS.join(', ')}`);
  const covers = lists.covers ?? [];
  if (values.covers !== undefined && !values.covers && (covers.length < 1 || covers.length > MAX_COVERS)) {
    problems.push(`covers lists ${covers.length} files; it needs 1 to ${MAX_COVERS} (a folder, written with a / at the end, counts as one)`);
  }
  for (const c of covers) {
    if (c.startsWith('/') || c.split(/[\\/]/).includes('..') || /^[a-z]+:/i.test(c)) problems.push(`covers "${c}" must be a path from the repo's top folder (like web/src/win/pages/Home.tsx, or web/src/win/control/ for a folder)`);
  }
  const featureRaw = strip(values.feature ?? '');
  if (values.feature !== undefined && !ID_RE.test(featureRaw)) problems.push(`feature "${featureRaw}" must be a feature's id: lower-case letters, digits and dashes`);
  const slots = commaList(values.slots ?? '');
  if (values.slots !== undefined && !slots.length) problems.push('slots is empty: name the slots (like changes.tab, changes.banner) or leave the line out');
  for (const sl of slots) if (!SLOT_RE.test(sl)) problems.push(`slots "${sl}" must be a slot's name, like changes.tab`);
  for (const sl of new Set(slots.filter((x, i) => slots.indexOf(x) !== i))) problems.push(`slots lists ${sl} twice`);
  const keywords = commaList(values.keywords ?? '');
  if (values.keywords !== undefined && !keywords.length) problems.push('keywords is empty');
  const screenshots = commaList(values.screenshots ?? '');
  for (const s of screenshots) if (!SHOT_RE.test(s)) problems.push(`screenshots "${s}" must be a file name from docs/screenshots/ (like v2-preview.png)`);
  const editionRaw = strip(values.edition ?? '');
  if (values.edition !== undefined && editionRaw !== 'home' && editionRaw !== 'clean') problems.push(`edition "${editionRaw}" must be home (a topic only about a home-only part) or clean (only about the clean edition), or leave the line out`);
  const stamp = strip(values.stamp ?? '');
  if (stamp && !STAMP_RE.test(stamp)) problems.push(`stamp "${stamp}" isn't one the help check wrote: leave it empty and run npm run help:stamp -- ${id || '<id>'}`);

  const h1 = /^#\s+(.+)$/m.exec(split.body);
  const title = strip(values.title ?? '') || (h1 ? plainInline(h1[1]) : '') || id;
  return { id, title, kind: kindOk ? kindRaw as TopicKind : 'feature', covers, feature: featureRaw && ID_RE.test(featureRaw) ? featureRaw : null, slots, keywords, screenshots, edition: editionRaw === 'home' || editionRaw === 'clean' ? editionRaw : null, stamp, body: split.body, bodyLine: split.bodyLine, problems };
}

/**
 * Rewrite a topic file's `stamp:` line: only that line's text; every line keeps its own ending (a file may mix Windows
 * and Unix line ends), and the rest stays byte for byte. Null when the front matter has no stamp line.
 */
export function withStamp(text: string, stamp: string): string | null {
  const lines = text.split(/(?<=\n|\r(?!\n))/);
  const bare = (l: string) => l.replace(/(?:\r\n|\n|\r)$/, '');
  if (bare(lines[0] ?? '').replace(/^\uFEFF/, '').trim() !== '---') return null;
  const end = lines.findIndex((l, i) => i > 0 && bare(l).trim() === '---');
  const at = end < 0 ? -1 : lines.findIndex((l, i) => i > 0 && i < end && /^stamp\s*:/.test(bare(l)));
  if (at < 0) return null;
  lines[at] = `stamp: ${stamp}${lines[at].slice(bare(lines[at]).length)}`;
  return lines.join('');
}

/* ------------------------------------------------------------------ the glossary */

export interface GlossaryTerm { term: string; anchor: string; /** its definition, Markdown */ text: string; line: number }
export interface Glossary { title: string; intro: string; terms: GlossaryTerm[]; problems: string[] }

/** The glossary's Markdown (after its front matter, if it has one) and the file line it starts on. */
export function glossaryBody(text: string): { body: string; firstLine: number } {
  const split = splitFrontMatter(text);
  return split.front ? { body: split.body, firstLine: split.bodyLine } : { body: text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'), firstLine: 1 };
}

/** Read glossary.md: an optional `# ` title and intro, then a term per `## ` heading with its definition under it. */
export function parseGlossary(text: string): Glossary {
  const problems: string[] = [];
  const { body, firstLine: offset } = glossaryBody(text);
  let title = 'Glossary';
  const intro: string[] = [];
  const terms: GlossaryTerm[] = [];
  let cur: GlossaryTerm | null = null;
  let fence = false;
  body.split('\n').forEach((line, i) => {
    if (/^\s*```/.test(line)) fence = !fence;
    const h = fence ? null : /^(#{1,2})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h && h[1] === '#' && !cur && !terms.length) { title = plainInline(h[2]); return; }
    if (h && h[1] === '##') {
      cur = { term: plainInline(h[2]), anchor: slug(h[2]), text: '', line: offset + i };
      terms.push(cur);
      return;
    }
    if (cur) cur.text += (cur.text ? '\n' : '') + line; else intro.push(line);
  });
  const seen = new Map<string, string>();
  for (const t of terms) {
    t.text = t.text.trim();
    if (!t.anchor) problems.push(`line ${t.line}: the term "${t.term}" makes no anchor`);
    else if (seen.has(t.anchor)) problems.push(`line ${t.line}: "${t.term}" makes the same anchor as "${seen.get(t.anchor)}" (#${t.anchor})`);
    else seen.set(t.anchor, t.term);
    if (!t.text) problems.push(`line ${t.line}: "${t.term}" has no definition`);
  }
  if (!terms.length) problems.push('no terms: each term is a "## " heading with its definition under it');
  return { title, intro: intro.join('\n').trim(), terms, problems };
}

/* ------------------------------------------------------------------ links */

/** Files CodeWorks' own server serves that a topic may link to (they open in a new tab): the full third-party notices. */
export const SERVED_FILES: readonly string[] = ['/third-party-notices.txt'];
/** What an `action:<name>` link does (a button inside the page, not a place): the first-run tour, replayed. */
export type HelpAction = 'tour';

/** Where a link in a topic leads. */
export type HelpTarget =
  | { kind: 'topic'; id: string; anchor?: string }
  | { kind: 'glossary'; anchor?: string }
  | { kind: 'index' }
  | { kind: 'external'; url: string }
  | { kind: 'shot'; name: string }
  | { kind: 'action'; name: HelpAction }
  | { kind: 'bad'; href: string };

/**
 * Read a link's address: `help:<id>`, `help:<id>#<heading>`, `help:glossary#<term>`, `help:index`, `shot:<file>` (a
 * screenshot), `action:tour` (a button that replays the tour), an https address, or one of CodeWorks' own files in SERVED_FILES. Anything else is 'bad' (shown as
 * plain text, and the help check fails on it).
 */
export function parseHref(href: string): HelpTarget {
  if (SERVED_FILES.includes(href.trim())) return { kind: 'external', url: href.trim() };
  const h = href.trim();
  const help = /^help:([a-z0-9-]+)(?:#([a-z0-9-]*))?$/.exec(h);
  if (help) {
    const anchor = help[2] || undefined;
    if (help[1] === 'glossary') return { kind: 'glossary', ...(anchor ? { anchor } : {}) };
    if (help[1] === 'index') return anchor ? { kind: 'bad', href: h } : { kind: 'index' };
    return { kind: 'topic', id: help[1], ...(anchor ? { anchor } : {}) };
  }
  if (h === 'action:tour') return { kind: 'action', name: 'tour' };
  const shot = /^shot:(.+)$/.exec(h);
  if (shot) return SHOT_RE.test(shot[1]) ? { kind: 'shot', name: shot[1] } : { kind: 'bad', href: h };
  // An outside address: https only, no sign-in part (user:pass@), a plain host; the lengths are bounded so a long line costs nothing.
  if (/^https:\/\/[^\s@/?#]{1,200}(?:[/?#][^\s]{0,500})?$/i.test(h)) return { kind: 'external', url: h };
  return { kind: 'bad', href: h };
}

/** A place in Help: a topic (by id), or Help's own Glossary or Index page, and maybe a heading or term on it. */
export interface HelpPlace { topic: string; anchor?: string }

/** Where a help: link takes the Help page; null for any other link. */
export function placeOf(t: HelpTarget): HelpPlace | null {
  if (t.kind === 'topic') return { topic: t.id, ...(t.anchor ? { anchor: t.anchor } : {}) };
  if (t.kind === 'glossary') return { topic: 'glossary', ...(t.anchor ? { anchor: t.anchor } : {}) };
  if (t.kind === 'index') return { topic: 'index' };
  return null;
}

/**
 * A Help place's address: `/#help/<topic>[/<anchor>]`. Help's links carry it, so one opened in a new tab or window
 * opens Help there (nav.ts reads it); always the main window's address, never an extra screen's.
 */
export const helpHref = (p: HelpPlace) => `/#help/${p.topic}${p.anchor ? `/${p.anchor}` : ''}`;

export interface FoundLink { text: string; href: string; image: boolean; /** 1-based line (counting from `firstLine`) */ line: number }

/** The line of a joined block's text at `offset`. */
const lineAt = (marks: LineMarks, fallback: number) => (offset: number) => {
  let line = marks[0]?.[1] ?? fallback;
  for (const [o, l] of marks) { if (o <= offset) line = l; else break; }
  return line;
};

/**
 * Every link and picture in some Markdown, as the page shows them: in the blocks mdBlocks makes, so a link whose words
 * wrap onto the next line is found, and nothing inside code is. `firstLine`: the file line the Markdown starts on.
 */
export function findLinks(md: string, firstLine = 1): FoundLink[] {
  const out: FoundLink[] = [];
  // As Markdown.tsx's Inline does: a link's words show no links, but do show pictures; bold and italics show both.
  const scan = (text: string, line: (offset: number) => number, base: number, noLinks: boolean) => {
    const re = new RegExp(INLINE.source, 'g');
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const at = base + m.index;
      if (m[4] !== undefined) out.push({ text: m[4], href: m[5], image: true, line: line(at) });
      else if (m[6] !== undefined) {
        if (!noLinks) out.push({ text: m[6], href: m[7], image: false, line: line(at) });
        scan(m[6], line, at + 1, true);
      } else if (m[8] !== undefined) scan(m[8], line, at + 2, noLinks);
      else if (m[9] !== undefined) scan(m[9], line, at + 1, noLinks);
    }
  };
  const walk = (blocks: MdBlock[]) => {
    for (const b of blocks) {
      if (b.t === 'h') scan(b.text, () => b.line, 0, false);
      else if (b.t === 'p') scan(b.text, lineAt(b.marks, firstLine), 0, false);
      else if (b.t === 'list') for (const it of b.items) { scan(it.text, lineAt(it.marks, firstLine), 0, false); walk(it.children); }
      else if (b.t === 'quote') walk(b.blocks);
      else if (b.t === 'table') {
        // The page shows as many cells in a row as the table has columns.
        for (const c of b.head) scan(c, () => b.line, 0, false);
        b.rows.forEach((r, i) => r.slice(0, b.head.length).forEach((c) => scan(c, () => b.rowLines[i], 0, false)));
      }
    }
  };
  walk(mdBlocks(md, firstLine));
  return out;
}

export interface Heading { level: number; text: string; anchor: string; line: number }

/** A Markdown body's headings (also in lists and quotes, never in code), with the anchors `help:<id>#<anchor>` links use. */
export function headings(md: string): Heading[] {
  const out: Heading[] = [];
  const walk = (blocks: MdBlock[]) => {
    for (const b of blocks) {
      if (b.t === 'h') out.push({ level: b.level, text: plainInline(b.text), anchor: slug(b.text), line: b.line });
      else if (b.t === 'list') for (const it of b.items) walk(it.children);
      else if (b.t === 'quote') walk(b.blocks);
    }
  };
  walk(mdBlocks(md));
  return out;
}

/** The screenshots some Markdown shows (`![…](shot:<file>)`) or links to (`[…](shot:<file>)`). */
export function shotsIn(md: string): string[] {
  return findLinks(md).map((l) => parseHref(l.href)).flatMap((t) => (t.kind === 'shot' ? [t.name] : []));
}

/** Every screenshot Help uses: the topics' `shot:` pictures and `screenshots:` lists, and the glossary's pictures. */
export function referencedShots(topics: readonly string[], glossary: string | null): string[] {
  const names = new Set<string>();
  for (const text of topics) {
    const t = parseTopic(text);
    for (const s of [...t.screenshots, ...shotsIn(t.body)]) if (SHOT_RE.test(s)) names.add(s);
  }
  if (glossary) for (const s of shotsIn(glossaryBody(glossary).body)) names.add(s);
  return [...names].sort();
}

/* ------------------------------------------------------------------ what the Help page shows */

export interface HelpTopic extends ParsedTopic {
  /** The contents group it shows under: the manifest's, else its own kind. */
  group: TopicKind;
  /** Its place in that group: the manifest's, else after every listed topic (then by title). */
  order: number;
  /** Plain text of the body, for search. */
  text: string;
}

export interface IndexTarget { kind: 'topic' | 'glossary'; /** a topic id, or a glossary anchor */ id: string; label: string }
export interface IndexEntry { label: string; targets: IndexTarget[] }
export interface IndexLetter { letter: string; entries: IndexEntry[] }

export interface HelpContent {
  topics: HelpTopic[];
  byId: ReadonlyMap<string, HelpTopic>;
  /** Contents: each group with its topics in order (groups with none left out). */
  groups: Array<{ id: TopicKind; label: string; topics: HelpTopic[] }>;
  glossary: Glossary | null;
  index: IndexLetter[];
  /** Screenshot file name → its address in this build. */
  shots: Readonly<Record<string, string>>;
}

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const letterOf = (label: string) => {
  const c = label.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').charAt(0).toUpperCase();
  return c >= 'A' && c <= 'Z' ? c : '#';
};

/**
 * The A to Z index: every topic's title and keywords and every glossary term, each leading to its topic (or its place
 * in the glossary). The same words from several places are one entry with several links.
 */
export function buildIndex(topics: ReadonlyArray<Pick<ParsedTopic, 'id' | 'title' | 'keywords'>>, terms: readonly GlossaryTerm[]): IndexLetter[] {
  const entries = new Map<string, { label: string; strong: boolean; targets: IndexTarget[] }>();
  const add = (label: string, target: IndexTarget, strong: boolean) => {
    const l = label.replace(/\s+/g, ' ').trim();
    if (!l) return;
    const key = l.toLowerCase();
    const e = entries.get(key);
    if (!e) { entries.set(key, { label: l, strong, targets: [target] }); return; }
    if (strong && !e.strong) { e.label = l; e.strong = true; }
    if (!e.targets.some((t) => t.kind === target.kind && t.id === target.id)) e.targets.push(target);
  };
  for (const t of topics) {
    add(t.title, { kind: 'topic', id: t.id, label: t.title }, true);
    for (const k of t.keywords) add(k, { kind: 'topic', id: t.id, label: t.title }, false);
  }
  for (const g of terms) if (g.anchor) add(g.term, { kind: 'glossary', id: g.anchor, label: 'Glossary' }, true);
  const letters = new Map<string, IndexEntry[]>();
  for (const e of [...entries.values()].sort((a, b) => collator.compare(a.label, b.label))) {
    const own = e.label.toLowerCase();
    // The topic the words are the title of first, then the other topics by title, then the glossary.
    const targets = [...e.targets].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'topic' ? -1 : 1)
      || Number(b.label.toLowerCase() === own) - Number(a.label.toLowerCase() === own) || collator.compare(a.label, b.label));
    const letter = letterOf(e.label);
    if (!letters.has(letter)) letters.set(letter, []);
    letters.get(letter)!.push({ label: e.label, targets });
  }
  return [...letters.entries()].sort(([a], [b]) => (a === '#' ? 1 : b === '#' ? -1 : a.localeCompare(b))).map(([letter, list]) => ({ letter, entries: list }));
}

/** Every topic file and the glossary, read and arranged for the Help page. `files`: file path → its text. */
export function buildContent(files: Readonly<Record<string, string>>, glossaryText: string | null, shots: Readonly<Record<string, string>> = {}): HelpContent {
  const topics: HelpTopic[] = Object.entries(files).map(([file, text]) => {
    const fileId = file.split('/').pop()!.replace(/\.md$/, '');
    const t = parseTopic(text, fileId);
    const place = manifestPlace(t.id);
    return { ...t, group: place?.group ?? t.kind, order: place?.order ?? Number.MAX_SAFE_INTEGER, text: plainText(t.body) };
  }).filter((t) => !(RESERVED_IDS as readonly string[]).includes(t.id));
  topics.sort((a, b) => a.order - b.order || collator.compare(a.title, b.title));
  const byId = new Map<string, HelpTopic>();
  for (const t of topics) if (!byId.has(t.id)) byId.set(t.id, t);
  const glossary = glossaryText === null ? null : parseGlossary(glossaryText);
  return {
    topics: [...byId.values()],
    byId,
    groups: GROUPS.map((g) => ({ id: g.id, label: g.label, topics: [...byId.values()].filter((t) => t.group === g.id) })).filter((g) => g.topics.length),
    glossary,
    index: buildIndex([...byId.values()], glossary?.terms ?? []),
    shots,
  };
}

/* ------------------------------------------------------------------ search */

export interface SearchHit {
  kind: 'topic' | 'glossary';
  /** a topic id, or a glossary anchor */
  id: string;
  title: string;
  snippet: string;
  score: number;
  /** It has some of the words looked for, not all of them. */
  partial: boolean;
}

/**
 * The small words a question is made of ("how do I …", "why is the …"): a result needn't have them. A search made of
 * nothing else looks for them after all.
 */
export const SMALL_WORDS: ReadonlySet<string> = new Set([
  'a', 'about', 'all', 'an', 'and', 'any', 'anything', 'are', 'as', 'at', 'be', 'by', 'can', 'cant', "can't", 'could', 'do', 'does',
  'doesnt', "doesn't", 'dont', "don't", 'for', 'from', 'get', 'how', 'i', "i'm", 'if', 'in', 'into', 'is', 'it', 'its', "it's",
  'me', 'my', 'nothing', 'of', 'on', 'or', 'should', 'so', 'some', 'something', 'that', 'the', 'there', 'this', 'to', 'up', 'was',
  'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with', 'would', 'you', 'your',
]);

/** A word as typed and the stem it is looked for by ("showing" → "show", "notes" → "note"), so other forms count too. */
interface Word { word: string; stem: string; whole: RegExp; start: RegExp; every: RegExp }
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function wordOf(word: string): Word {
  const cut = word.replace(/(?:ing|ed|(?<!s)s)$/, '');
  const stem = word.length >= 4 && cut.length >= 3 ? cut : word;
  const start = `(?<![\\p{L}\\p{N}])${escapeRe(stem)}`;
  return {
    word, stem,
    whole: new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(word)}(?![\\p{L}\\p{N}])`, 'u'),
    start: new RegExp(start, 'u'),
    every: new RegExp(start, 'gu'),
  };
}
/** 2: the word itself, 1: a word starting with its stem ("log" in "Logcat", "show" in "shows"), 0: neither. */
const matchOf = (field: string, w: Word) => (w.whole.test(field) ? 2 : w.start.test(field) ? 1 : 0);
const countOf = (field: string, w: Word) => Math.min(5, field.match(w.every)?.length ?? 0);

/** A short piece of `text` around the first of `words` it has. */
export function snippet(text: string, words: readonly string[], width = 150): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const low = flat.toLowerCase();
  const at = words.map((w) => low.indexOf(w)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
  let start = Math.max(0, at - Math.floor(width / 3));
  if (start > 0) { const sp = flat.indexOf(' ', start); start = sp >= 0 && sp < at ? sp + 1 : start; }
  let end = Math.min(flat.length, start + width);
  if (end < flat.length) { const sp = flat.lastIndexOf(' ', end); end = sp > at ? sp : end; }
  return `${start > 0 ? '… ' : ''}${flat.slice(start, end)}${end < flat.length ? ' …' : ''}`;
}

/**
 * Search the topics (title, keywords and text) and the glossary (terms and definitions). Words count where a word
 * starts ("log" finds "Logcat", never "dialog"), and other forms of a word count too ("showing" finds "shows").
 * The small words of a question (SMALL_WORDS) needn't be found. Results with every other word come first; after them,
 * those with only some (`partial`), most words first. Within that, a title counts most, then keywords (a keyword phrase
 * in the question, or one holding all its words, counts extra), then the text.
 */
export function searchHelp(query: string, topics: readonly HelpTopic[], terms: readonly GlossaryTerm[] = []): SearchHit[] {
  const typed = query.toLowerCase().split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean);
  if (!typed.length) return [];
  const big = typed.filter((w) => !SMALL_WORDS.has(w));
  const words = [...new Set(big.length ? big : typed)].map(wordOf);
  const q = typed.join(' ');
  const padded = ` ${q} `;
  const hits: Array<SearchHit & { found: number }> = [];
  for (const t of topics) {
    const title = t.title.toLowerCase(), text = t.text.toLowerCase();
    const kws = t.keywords.map((k) => k.toLowerCase());
    let found = 0, score = 0;
    for (const w of words) {
      const inTitle = matchOf(title, w), inKw = Math.max(0, ...kws.map((k) => matchOf(k, w))), inText = matchOf(text, w);
      if (!inTitle && !inKw && !inText) continue;
      found++;
      score += [0, 6, 10][inTitle] + [0, 4, 6][inKw] + (inText ? (inText === 2 ? 1 : 0.5) + countOf(text, w) * 0.2 : 0);
    }
    if (!found) continue;
    if (title === q) score += 20; else if (title.startsWith(q)) score += 8;
    // A keyword phrase in what was typed, or one keyword with every word looked for ("blank preview").
    if (kws.some((k) => k === q || (k.includes(' ') && padded.includes(` ${k} `)) || (words.length > 1 && words.every((w) => matchOf(k, w))))) score += 8;
    hits.push({ kind: 'topic', id: t.id, title: t.title, snippet: snippet(t.text, words.map((w) => w.stem)), score, partial: found < words.length, found });
  }
  for (const g of terms) {
    const term = g.term.toLowerCase(), def = plainText(g.text);
    const low = def.toLowerCase();
    let found = 0, score = 0;
    for (const w of words) {
      const inTerm = matchOf(term, w), inDef = matchOf(low, w);
      if (!inTerm && !inDef) continue;
      found++;
      score += [0, 6, 9][inTerm] + (inDef ? 1 : 0);
    }
    if (!found) continue;
    if (term === q) score += 18;
    hits.push({ kind: 'glossary', id: g.anchor, title: g.term, snippet: snippet(def, words.map((w) => w.stem)), score, partial: found < words.length, found });
  }
  return hits.sort((a, b) => b.found - a.found || b.score - a.score || collator.compare(a.title, b.title)).map(({ found: _found, ...h }) => h);
}
