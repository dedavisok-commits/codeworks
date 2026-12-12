// @vitest-environment node
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { helpForEdition, stripHomeOnly, topicEdition, type HelpEdition } from './edition';
import { findLinks, glossaryBody, headings, parseGlossary, parseHref, parseTopic } from './format';

// In each edition's rendered Help, every help:<topic>, help:<topic>#<heading> and help:glossary#<term> link must lead to a
// topic, heading or glossary term that is in the SAME edition. Anchors come from format.ts (parseGlossary / headings), not
// from a guess here.
//
// helpForEdition turns a link to a left-out topic or heading into plain words, so the first check alone is quiet about a
// topic. For glossary terms that is not enough: a term put inside a home-only block while a sentence the clean edition keeps
// still links to it loses its definition for the clean reader, without a sign. So the second check reads the links of what
// the edition keeps before that fix-up and fails on any that lead to a glossary term the edition does not have. The cure is
// to move the term out of the home-only block, or to put the linking sentence in one too.

const dir = path.dirname(fileURLToPath(import.meta.url));
const topicsDir = path.join(dir, 'topics');
const files: Record<string, string> = {};
for (const f of fs.readdirSync(topicsDir)) if (f.endsWith('.md')) files[`./topics/${f}`] = fs.readFileSync(path.join(topicsDir, f), 'utf8');
const glossary = fs.readFileSync(path.join(dir, 'glossary.md'), 'utf8');

const idOf = (file: string) => file.split('/').pop()!.replace(/\.md$/, '');

/** The topics (id -> heading anchors) and glossary terms an edition has. */
function placesIn(edition: HelpEdition) {
  const help = helpForEdition(files, glossary, edition);
  const topics = new Map<string, Set<string>>();
  for (const [file, text] of Object.entries(help.files)) topics.set(idOf(file), new Set(headings(parseTopic(text, idOf(file)).body).map((h) => h.anchor)));
  const terms = new Set<string>(help.glossary === null ? [] : parseGlossary(help.glossary).terms.map((t) => t.anchor));
  return { help, topics, terms };
}

/** Links that lead nowhere in the edition, read from `sources` (name, Markdown body, first file line). */
function badLinks(edition: HelpEdition, sources: [string, string, number][], glossaryOnly: boolean): string[] {
  const { topics, terms } = placesIn(edition);
  const bad: string[] = [];
  for (const [name, body, first] of sources) {
    for (const l of findLinks(body, first)) {
      if (l.image) continue;
      const t = parseHref(l.href);
      const where = `${name}:${l.line}: "${l.text}" -> ${l.href}`;
      if (t.kind === 'glossary' && t.anchor && !terms.has(t.anchor)) bad.push(`${where} (no such glossary term in ${edition})`);
      if (glossaryOnly || t.kind !== 'topic') continue;
      const hs = topics.get(t.id);
      if (!hs) bad.push(`${where} (no such topic in ${edition})`);
      else if (t.anchor && !hs.has(t.anchor)) bad.push(`${where} (no such heading in ${edition})`);
    }
  }
  return bad;
}

/** What the edition shows, after helpForEdition. */
function renderedSources(edition: HelpEdition): [string, string, number][] {
  const { help } = placesIn(edition);
  const out: [string, string, number][] = Object.entries(help.files).map(([f, t]) => [idOf(f), parseTopic(t, idOf(f)).body, 1]);
  if (help.glossary !== null) { const g = glossaryBody(help.glossary); out.push(['glossary', g.body, g.firstLine]); }
  return out;
}

/** What the edition keeps, before helpForEdition plain-words the links to what it left out. */
function keptSources(edition: HelpEdition): [string, string, number][] {
  const other: HelpEdition = edition === 'clean' ? 'home' : 'clean';
  const out: [string, string, number][] = [];
  for (const [f, t] of Object.entries(files)) {
    if (topicEdition(t) === other) continue;
    const p = parseTopic(stripHomeOnly(t, edition), idOf(f));
    out.push([idOf(f), p.body, 1]);
  }
  const g = glossaryBody(stripHomeOnly(glossary, edition));
  out.push(['glossary', g.body, g.firstLine]);
  return out;
}

describe('Help links resolve inside each edition', () => {
  for (const edition of ['home', 'clean'] as const) {
    it(`${edition}: every help: link on the rendered pages leads somewhere that exists`, () => {
      expect(badLinks(edition, renderedSources(edition), false)).toEqual([]);
    });
    it(`${edition}: no kept sentence links to a glossary term the edition leaves out`, () => {
      expect(badLinks(edition, keptSources(edition), true)).toEqual([]);
    });
  }
});
