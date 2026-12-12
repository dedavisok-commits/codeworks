/**
 * The CodeWorks Guide skill: CodeWorks' own Help, as a Claude Code plugin the clean edition ships, so a person can
 * ask their own session "how do I restore a file?" and get the answer in Help's words. Made at build time from the Help topics
 * and the glossary, never written by hand, so it can say nothing Help does not.
 *
 * Pure (no DOM, React or Node code), like edition.ts: scripts/guide-skill.ts reads the folder and writes the files, the clean
 * source's plan adds them to the tree, and the tests give it made-up topics.
 *
 * What it makes, as paths inside the plugin folder (mods/codeworks-guide):
 *   .claude-plugin/plugin.json           the plugin, named GUIDE_PLUGIN
 *   skills/ask/SKILL.md                  the skill: how to look a question up (typed as /cw-guide:ask <question>)
 *   skills/ask/reference/index.md        every topic: its file, title and the words people use for it
 *   skills/ask/reference/<topic id>.md   one per topic of the clean edition
 *   skills/ask/reference/glossary.md     the glossary
 * A topic is the clean edition's text (helpForEdition: home-only topics, passages and pictures gone, the box's name read as
 * "this server"). Pictures cannot travel into a session, so each becomes a plain sentence from its alt text; a link to
 * another topic names the reference file, and one to a glossary word is left as the word.
 */
import { helpForEdition } from './edition.ts';
import { parseGlossary, parseHref, parseTopic, ID_RE, KINDS, type TopicKind } from './format.ts';

export const GUIDE_PLUGIN = 'cw-guide';
export const GUIDE_SKILL = 'ask';
/** The skill's description is held to this many characters (the server's check, features/skills-pack/check.ts, holds the same). */
export const GUIDE_DESCRIPTION_MAX = 300;
const REF = `skills/${GUIDE_SKILL}/reference`;
const MAX_TEXT = 1_000_000;

/** One line of Markdown with its pictures and its links made plain. A line is cut at 8000 characters first: Help has none that long. */
export function guideLine(line: string): string {
  const l = line.length > 8000 ? line.slice(0, 8000) : line;
  // a picture or a link has "](": a line without it is left as it is, with no pattern run on it (a 1 MB text of short lines costs a scan)
  if (!l.includes('](')) return l;
  return l
    .replace(/!\[([^\]\n]{0,2000})\]\(\s*shot:[^)\s\n]{1,200}\s*\)/g, (_w, alt: string) => {
      // a caption numbers its parts ("1: the list; 3: the button"): the numbers point into a picture that is not here
      const text = alt.replace(/(^|[;,.]\s+|^\s+)\d{1,2}\s*:\s+/g, '$1').trim();
      return text ? `(Picture, not shown here: ${text})` : '';
    })
    .replace(/\[([^\]\n]{1,300})\]\(\s*([^()\s\n]{1,300})\s*\)/g, (whole, words: string, href: string) => {
      const t = parseHref(href);
      if (t.kind === 'topic') return `${words} (see \`reference/${t.id}.md\`)`;
      // a glossary word is looked up only when asked (the skill says how); a note after every one would drown the text
      if (t.kind === 'glossary') return words;
      if (t.kind === 'index') return `${words} (see \`reference/index.md\`)`;
      if (t.kind === 'external') return `${words} (${t.url})`;
      return words;
    });
}

/** A topic's or the glossary's Markdown with every picture and Help link made plain. Fenced code is left as it is. */
export function guideText(md: string): string {
  let fence = false;
  // Help's longest file is far under this; a text over it is cut rather than run through every pattern
  const text = md.length > MAX_TEXT ? md.slice(0, MAX_TEXT) : md;
  return text.replace(/\r\n?/g, '\n').split('\n').map((line) => {
    if (/^\s*(?:```|~~~)/.test(line)) { fence = !fence; return line; }
    return fence ? line : guideLine(line);
  }).join('\n');
}

const KIND_TITLES: Record<TopicKind, string> = { start: 'Start here', window: 'Windows', feature: 'Features' };

/** The words for the skill's description and body: how to look a question up. Checked by the server like any skill text. */
export function skillMd(): string {
  return [
    '---',
    `name: ${GUIDE_SKILL}`,
    "description: Answer a question about using CodeWorks, the app this session runs in (its windows and features), from CodeWorks' own Help. Type /cw-guide:ask followed by the question.",
    'disable-model-invocation: true',
    'argument-hint: <your question about CodeWorks>',
    '---',
    '',
    '# Ask the CodeWorks Help',
    '',
    `The person asked about CodeWorks, the app they work in: $ARGUMENTS`,
    '',
    'If that is empty, ask what they want to know, in one line, and stop.',
    '',
    "CodeWorks' own Help is in the `reference` folder next to this file. It is the app's own wording, so answer from it, not from memory.",
    '',
    '1. Read `reference/index.md`. Pick the one to three topics that fit the question, by their titles and the words listed with them.',
    '2. Open each picked file, `reference/<id>.md`. Some are long: read the lines that start with `#` first, then only the sections that answer the question. A topic\'s "How to open it" section says where to click.',
    '3. If the question uses a word you do not know, find it in `reference/glossary.md` (one `##` heading per word).',
    '4. Answer in short numbered steps with the exact names of buttons, windows and menus as the Help writes them. The text says "Picture" where a picture was; you cannot show it, so describe where to look in words, and say the Help page in CodeWorks has the same steps with pictures.',
    '5. If the Help does not cover the question, say so plainly. Do not guess, and do not change any file.',
    '6. If the question is not about CodeWorks itself (the person\'s own code, git, a tool), say this skill is only for CodeWorks and answer it the usual way.',
    '',
  ].join('\n');
}

export function pluginJson(): string {
  return JSON.stringify({
    name: GUIDE_PLUGIN,
    version: '0.1.0',
    description: "CodeWorks' own Help as a skill: type /cw-guide:ask and a question. Made from the Help topics when CodeWorks is built; nothing here is written by hand.",
  }, null, 2) + '\n';
}

export interface Guide { files: Record<string, string>; topics: string[]; problems: string[] }

/**
 * The plugin's files from the Help source: `topics` is topic file path → text and `glossary` the glossary's text, as
 * helpForEdition takes them. Given the clean edition's Help already, it makes the same files (the clean pass is idempotent).
 */
export function buildGuide(topics: Readonly<Record<string, string>>, glossary: string | null): Guide {
  const help = helpForEdition(topics, glossary, 'clean');
  const files: Record<string, string> = Object.create(null) as Record<string, string>;
  const problems: string[] = [];
  const rows: Array<{ id: string; title: string; kind: TopicKind; keywords: string[] }> = [];
  for (const [file, text] of Object.entries(help.files).sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const id = file.split('/').pop()!.replace(/\.md$/, '');
    const t = parseTopic(text, id);
    if (!ID_RE.test(t.id) || t.id === 'glossary' || t.id === 'index') { problems.push(`topic "${id.slice(0, 40)}" has an id the guide cannot use`); continue; }
    files[`${REF}/${t.id}.md`] = guideText(t.body.replace(/^\s*\n/, '')).trimEnd() + '\n';
    rows.push({ id: t.id, title: t.title, kind: t.kind, keywords: t.keywords });
  }
  if (help.glossary !== null) {
    const g = parseGlossary(help.glossary);
    const out = ['# Glossary', '', 'The words you meet in CodeWorks and Claude Code, A to Z.', ''];
    for (const term of g.terms) out.push(`## ${term.term}`, '', guideText(term.text.trim()), '');
    files[`${REF}/glossary.md`] = out.join('\n').trimEnd() + '\n';
  }
  const idx = ['# CodeWorks Help: index', '', 'One file per topic, grouped as Help groups them. After each title, the words people use for it.', ''];
  for (const kind of KINDS) {
    const group = rows.filter((r) => r.kind === kind).sort((a, b) => a.title.localeCompare(b.title));
    if (!group.length) continue;
    idx.push(`## ${KIND_TITLES[kind]}`, '');
    for (const r of group) {
      // the earliest-written keywords first (they are the ones the topic's author put first), whole ones, up to 300 characters
      let words = '';
      for (const k of r.keywords) { if ((words ? words.length + 2 : 0) + k.length > 300) break; words += (words ? ', ' : '') + k; }
      idx.push(`- \`reference/${r.id}.md\`: ${r.title}${words ? `. Words: ${words}` : ''}`);
    }
    idx.push('');
  }
  if (help.glossary !== null) idx.push('The glossary is `reference/glossary.md`.', '');
  files[`${REF}/index.md`] = idx.join('\n');
  files['.claude-plugin/plugin.json'] = pluginJson();
  files[`skills/${GUIDE_SKILL}/SKILL.md`] = skillMd();
  const sorted: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const k of Object.keys(files).sort()) sorted[k] = files[k];
  return { files: sorted, topics: rows.map((r) => r.id).sort(), problems: [...problems, ...guideProblems(sorted, rows.map((r) => r.id))] };
}

/** What is wrong with a made guide: a clean topic without its file, a picture or Help link left, a description too long. */
export function guideProblems(files: Readonly<Record<string, string>>, topicIds: readonly string[]): string[] {
  const problems: string[] = [];
  for (const id of topicIds) if (!Object.hasOwn(files, `${REF}/${id}.md`)) problems.push(`no reference file for the topic "${id}"`);
  for (const need of ['.claude-plugin/plugin.json', `skills/${GUIDE_SKILL}/SKILL.md`, `${REF}/index.md`]) {
    if (!Object.hasOwn(files, need)) problems.push(`${need} is missing`);
  }
  for (const [file, text] of Object.entries(files)) {
    if (!file.startsWith(REF)) continue;
    let bad = 0;
    let fence = false;
    for (const line of text.split('\n')) {
      if (/^\s*(?:```|~~~)/.test(line)) { fence = !fence; continue; }
      if (!fence && /\]\(\s*(?:shot|help|action):/.test(line.length > 8000 ? line.slice(0, 8000) : line)) bad++;
    }
    if (bad) problems.push(`${file.slice(REF.length + 1)}: ${bad} picture or Help link(s) left`);
  }
  const skill = files[`skills/${GUIDE_SKILL}/SKILL.md`] ?? '';
  const d = /^description:[ \t]*(.*)$/m.exec(skill.slice(0, 2000));
  if (!d) problems.push('the skill has no description');
  else if (d[1].length > GUIDE_DESCRIPTION_MAX) problems.push(`the description is over ${GUIDE_DESCRIPTION_MAX} characters`);
  return problems;
}
