/**
 * Help for the two editions. One set of topic files serves both:
 *
 * - A topic that is only about a home-only part (the rented-server tools, an always-on assistant...) has `edition: home` in its
 *   front matter. The clean build leaves it out whole. One that is only about the clean edition (the Welcome page, Sign in
 *   to Claude) has `edition: clean`; the home build leaves it out whole.
 * - A passage inside a topic or the glossary that is only about a home-only part sits between two marker lines, each on a
 *   line of its own:
 *       <!-- home-only -->
 *       ...
 *       <!-- /home-only -->
 *   The home build drops just the two marker lines; the clean build drops the markers and what is between them. A glossary
 *   term (a `## ` heading and its text) can sit inside a pair too. The inverse pair, `<!-- clean-only -->` and
 *   `<!-- /clean-only -->`, holds the clean edition's wording of a passage the home edition words its own way (the pair
 *   before it): the clean build keeps it, the home build drops it. Pairs do not nest.
 * - Links in what stays that lead to a topic, a glossary term or a heading that was left out become plain words.
 * - In the clean build the home box's name (the home profile's boxName) becomes "this server" ("This server" at a sentence start).
 *
 * Pure (no DOM, React or Node): the Vite plugin applies it at build time, so the clean build doesn't bundle what it
 * leaves out, and the tests apply it to files they make up.
 */

import { CLEAN_HIDDEN_SHOTS } from './cleanHiddenShots.ts';
import { HOME_PROFILE } from '../profile/home.ts';
import { headings, parseGlossary, parseHref, parseTopic, splitFrontMatter } from './format.ts';

export type HelpEdition = 'home' | 'clean';

const OPEN = /^[ \t]*<!--\s*home-only\s*-->[ \t]*$/;
const CLOSE = /^[ \t]*<!--\s*\/home-only\s*-->[ \t]*$/;
const CLEAN_OPEN = /^[ \t]*<!--\s*clean-only\s*-->[ \t]*$/;
const CLEAN_CLOSE = /^[ \t]*<!--\s*\/clean-only\s*-->[ \t]*$/;

/**
 * A text with its edition-only passages dealt with: the marker lines always go; what is between home-only markers stays in
 * the home edition and goes from the clean one, and what is between clean-only markers is the other way round.
 */
export function stripHomeOnly(text: string, edition: HelpEdition): string {
  const out: string[] = [];
  let inside: 'home' | 'clean' | null = null;
  for (const line of text.split('\n')) {
    if (OPEN.test(line)) { inside = 'home'; continue; }
    if (CLEAN_OPEN.test(line)) { inside = 'clean'; continue; }
    if (CLOSE.test(line) || CLEAN_CLOSE.test(line)) { inside = null; continue; }
    if (inside !== null && inside !== edition) continue;
    out.push(line);
  }
  return out.join('\n');
}

/** The home box's name in the clean edition's words: "this server", capitalised where a sentence, heading, item or cell starts. */
const HOME_BOX = HOME_PROFILE.boxName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BOX_AT_START = new RegExp(`(^|\\n[ \\t]*(?:(?:[-*+]|\\d+[.)])[ \\t]+)?(?:#{1,6}[ \\t]+)?(?:\\*\\*)?|[.!?:][ \\t]+(?:\\*\\*)?|\\|[ \\t]*(?:\\*\\*)?)${HOME_BOX}`, 'gi');
const BOX_ANYWHERE = new RegExp(HOME_BOX, 'gi');
export function boxWords(text: string): string {
  // The clean source runs with the clean profile as its home one, whose box name is these very words: nothing to say again
  // (read again, "This server" at a line's start would come out "this server").
  if (/^this server$/i.test(HOME_PROFILE.boxName)) return text;
  return text
    .replace(BOX_AT_START, '$1This server')
    .replace(BOX_ANYWHERE, 'this server');
}

/**
 * A topic file's front matter for an edition. Neither edition's Help page reads `covers:` or `stamp:` (they are for the help
 * check), so the clean build drops the covered file names (they name home-only code) and lists only the pictures its text
 * still shows; `home-keywords:` (search words that
 * only make sense at home) join `keywords:` at home and go in the clean build.
 */
export function frontForEdition(text: string, edition: HelpEdition): string {
  const split = splitFrontMatter(text);
  if (!split.front) return text;
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const end = split.front.length + 1;
  const front = lines.slice(1, end);
  const homeKeys = front.filter((l) => /^home-keywords\s*:/.test(l)).map((l) => l.replace(/^home-keywords\s*:/, '').trim()).filter(Boolean).join(', ');
  const out: string[] = [];
  let inCovers = false;
  for (const l of front) {
    if (/^home-keywords\s*:/.test(l)) { inCovers = false; continue; }
    if (/^covers\s*:/.test(l)) { inCovers = true; out.push(l); continue; }
    if (inCovers && /^\s*-/.test(l)) { if (edition === 'home') out.push(l); continue; }
    inCovers = false;
    if (edition === 'clean' && /^stamp\s*:/.test(l)) { out.push('stamp:'); continue; }
    // The clean build lists only the pictures its own text still shows: one of a home-only passage never ships.
    if (edition === 'clean' && /^screenshots\s*:/.test(l)) {
      const body = lines.slice(end).join('\n');
      const kept = l.replace(/^screenshots\s*:/, '').split(',').map((x) => x.trim()).filter((n) => n && body.includes(`shot:${n}`));
      out.push(`screenshots: ${kept.join(', ')}`.trimEnd());
      continue;
    }
    if (edition === 'home' && homeKeys && /^keywords\s*:/.test(l)) { out.push(`${l.trimEnd()}, ${homeKeys}`); continue; }
    out.push(l);
  }
  return [lines[0], ...out, ...lines.slice(end)].join('\n');
}

/**
 * The clean edition's text without the pictures it leaves out (cleanHiddenShots.ts): each `![…](shot:<name>)` of one goes,
 * and a line left holding nothing but spaces goes with it.
 */
export function dropHiddenShots(text: string, hidden: ReadonlySet<string> = CLEAN_HIDDEN_SHOTS): string {
  return text.split('\n').flatMap((l) => {
    const next = l.replace(/!\[[^\]]*\]\(\s*shot:([^)\s]+)\s*\)/g, (whole, name: string) => (hidden.has(name) ? '' : whole));
    return next !== l && !next.trim() ? [] : [next];
  }).join('\n');
}

/**
 * What is wrong with a text's edition markers (the help check reports these): a closing marker with nothing open, a pair
 * opened inside another, or a pair never closed (which would hide the rest of the text from one edition).
 */
export function markerProblems(text: string): string[] {
  const problems: string[] = [];
  let open: { kind: 'home' | 'clean'; line: number } | null = null;
  text.split('\n').forEach((line, i) => {
    const n = i + 1;
    const opens = OPEN.test(line) ? 'home' : CLEAN_OPEN.test(line) ? 'clean' : null;
    const closes = CLOSE.test(line) ? 'home' : CLEAN_CLOSE.test(line) ? 'clean' : null;
    if (opens) {
      if (open) problems.push(`line ${n}: a ${opens}-only pair starts inside the ${open.kind}-only pair that began on line ${open.line} (pairs do not nest)`);
      else open = { kind: opens, line: n };
    } else if (closes) {
      if (!open) problems.push(`line ${n}: a closing ${closes}-only marker with no opening one`);
      else if (open.kind !== closes) { problems.push(`line ${n}: the ${closes}-only marker closes a ${open.kind}-only pair (opened on line ${open.line})`); open = null; }
      else open = null;
    }
  });
  if (open) problems.push(`line ${(open as { line: number }).line}: a ${(open as { kind: string }).kind}-only pair is never closed`);
  return problems;
}

/** A topic's `edition:` front-matter value ('home' for a home-only topic, 'clean' for a clean-only one), or null. */
export function topicEdition(text: string): HelpEdition | null {
  const { front } = splitFrontMatter(text);
  const line = (front ?? []).find((l) => /^edition\s*:/.test(l));
  const v = line ? line.replace(/^edition\s*:/, '').trim().replace(/^["']|["']$/g, '') : '';
  return v === 'home' || v === 'clean' ? v : null;
}

export interface EditionHelp { files: Record<string, string>; glossary: string | null }

/**
 * The help files of an edition. `files`: topic file path → text (as format.ts buildContent takes them); `glossary`: its text
 * or null. Each edition leaves out the topics, passages and glossary terms that are only the other's; links to what was
 * left out become plain words. The clean edition also drops the pictures and covered-file lists it doesn't ship and says
 * "this server" for the box (see the top of this file).
 */
export function helpForEdition(files: Readonly<Record<string, string>>, glossary: string | null, edition: HelpEdition): EditionHelp {
  const clean = edition === 'clean';
  const other: HelpEdition = clean ? 'home' : 'clean';
  const keptFiles: Record<string, string> = {};
  const goneTopics = new Set<string>();
  const goneHeadings = new Map<string, Set<string>>();
  for (const [file, text] of Object.entries(files)) {
    const id = file.split('/').pop()!.replace(/\.md$/, '');
    if (topicEdition(text) === other) { goneTopics.add(id); continue; }
    const stripped = frontForEdition(clean ? dropHiddenShots(stripHomeOnly(text, edition)) : stripHomeOnly(text, edition), edition);
    keptFiles[file] = stripped;
    const before = headings(parseTopic(text, id).body).map((h) => h.anchor);
    const after = new Set(headings(parseTopic(stripped, id).body).map((h) => h.anchor));
    // headings that only one edition's passages have: the other edition's text is not "left out" but never had them
    goneHeadings.set(id, new Set(before.filter((a) => !after.has(a))));
  }
  const goneTerms = new Set<string>();
  let keptGlossary: string | null = null;
  if (glossary !== null) {
    keptGlossary = clean ? dropHiddenShots(stripHomeOnly(glossary, edition)) : stripHomeOnly(glossary, edition);
    const after = new Set(parseGlossary(keptGlossary).terms.map((t) => t.anchor));
    for (const t of parseGlossary(glossary).terms) if (!after.has(t.anchor)) goneTerms.add(t.anchor);
  }
  const unlink = (text: string) => text.replace(/\[([^\]]+)\]\(\s*(help:[^)\s]+)\s*\)/g, (whole, words: string, href: string) => {
    const t = parseHref(href);
    if (t.kind === 'topic' && (goneTopics.has(t.id) || (t.anchor && goneHeadings.get(t.id)?.has(t.anchor)))) return words;
    if (t.kind === 'glossary' && t.anchor && goneTerms.has(t.anchor)) return words;
    return whole;
  });
  const words = (t: string) => (clean ? boxWords(unlink(t)) : unlink(t));
  const out: Record<string, string> = {};
  for (const [file, text] of Object.entries(keptFiles)) out[file] = words(text);
  return { files: out, glossary: keptGlossary === null ? null : words(keptGlossary) };
}

