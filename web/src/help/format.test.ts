import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildContent, buildIndex, findLinks, headings, parseGlossary, parseHref, parseTopic, placeOf, plainText, referencedShots, searchHelp, slug, snippet, withStamp,
} from './format';
import { GROUPS, MANIFEST, NOT_IN_HELP, REQUIRED_IDS, TAB_TOPICS, WATCHED, manifestPlace } from './manifest';
import { tabIds, viewKinds } from './helpCheck';
import { NEWER_WINDOW_HELP, windowHelp } from './open';
import { VIEWS } from '../win/workbook';
import { TABS } from '../win/tabs';

// The clean source leaves the home-only topics out and lists their ids in home-topics.json (written
// only there): a topic the manifest or the window list names may be missing only if it is one of those.
const LEFT_OUT_FILE = path.join(import.meta.dirname, 'home-topics.json');
const LEFT_OUT: readonly string[] = fs.existsSync(LEFT_OUT_FILE) ? JSON.parse(fs.readFileSync(LEFT_OUT_FILE, 'utf8')) as string[] : [];
const topicHere = (id: string) => !LEFT_OUT.includes(id);

/** A topic file in the exact format, with parts swapped out per test. */
function topic(o: { id?: string; title?: string; kind?: string; covers?: string[]; keywords?: string; screenshots?: string; stamp?: string; body?: string; extra?: string } = {}): string {
  const lines = ['---', `id: ${o.id ?? 'preview'}`, `title: ${o.title ?? 'Preview window'}`, `kind: ${o.kind ?? 'window'}`, 'covers:'];
  for (const c of o.covers ?? ['web/src/panels/Preview/index.tsx', 'web/src/win/views.tsx']) lines.push(`  - ${c}`);
  lines.push(`keywords: ${o.keywords ?? 'dev server, port, localhost'}`);
  if (o.screenshots !== undefined) lines.push(`screenshots: ${o.screenshots}`);
  lines.push(`stamp:${o.stamp ? ` ${o.stamp}` : ''}`);
  if (o.extra) lines.push(o.extra);
  lines.push('---', o.body ?? '# Preview window\nShows a page your dev server serves.\n\n## How to open it\n1. Add window › Preview.\n');
  return lines.join('\n');
}

describe('topic files', () => {
  it('reads the exact format: front matter, then the Markdown body', () => {
    const t = parseTopic(topic({ screenshots: 'v2-preview.png, v2-files.png', keywords: 'dev server, "port" , localhost,' }), 'preview');
    expect(t.problems).toEqual([]);
    expect(t).toMatchObject({
      id: 'preview', title: 'Preview window', kind: 'window', covers: ['web/src/panels/Preview/index.tsx', 'web/src/win/views.tsx'],
      keywords: ['dev server', 'port', 'localhost'], screenshots: ['v2-preview.png', 'v2-files.png'], stamp: '', bodyLine: 12,
    });
    expect(t.body.startsWith('# Preview window\n')).toBe(true);
  });

  it('covers lines may also start at the left edge (YAML allows both); an empty one is a problem', () => {
    const t = parseTopic(topic().replace(/^ {2}- /gm, '- '), 'preview');
    expect(t.problems).toEqual([]);
    expect(t.covers).toEqual(['web/src/panels/Preview/index.tsx', 'web/src/win/views.tsx']);
    expect(parseTopic(topic().replace('covers:\n', 'covers:\n  -\n'), 'preview').problems).toEqual(['line 6: an empty "-" line under covers']);
  });

  it('a stamp, quotes and Windows line ends are read too', () => {
    const t = parseTopic(topic({ stamp: '0123456789ab', title: '"Preview window"' }).replace(/\n/g, '\r\n'), 'preview');
    expect(t.problems).toEqual([]);
    expect(t.stamp).toBe('0123456789ab');
    expect(t.title).toBe('Preview window');
    expect(t.body).not.toContain('\r');
  });

  it('a feature\'s own topic and the slots a shared topic explains are read from the front matter', () => {
    const t = parseTopic(topic({ extra: 'feature: notes-pad\nslots: changes.tab, changes.banner' }).replace('stamp:\n', 'stamp:\n'), 'preview');
    expect(t.problems).toEqual([]);
    expect(t.feature).toBe('notes-pad');
    expect(t.slots).toEqual(['changes.tab', 'changes.banner']);
    const plain = parseTopic(topic(), 'preview');
    expect([plain.feature, plain.slots]).toEqual([null, []]);
    expect(parseTopic(topic({ extra: 'feature: Not An Id' }), 'preview').problems).toEqual(['feature "Not An Id" must be a feature\'s id: lower-case letters, digits and dashes']);
    expect(parseTopic(topic({ extra: 'slots: changes' }), 'preview').problems).toEqual(['slots "changes" must be a slot\'s name, like changes.tab']);
    expect(parseTopic(topic({ extra: 'slots: a.b, a.b' }), 'preview').problems).toEqual(['slots lists a.b twice']);
    expect(parseTopic(topic({ extra: 'slots:' }), 'preview').problems).toEqual(['slots is empty: name the slots (like changes.tab, changes.banner) or leave the line out']);
  });

  it('says plainly what is wrong with bad front matter', () => {
    const problems = (text: string, file = 'preview') => parseTopic(text, file).problems.join(' | ');
    expect(problems('# Preview\nno front matter')).toMatch(/doesn't start with a "---" line/);
    expect(problems('---\nid: preview\ntitle: x\n')).toMatch(/no closing "---" line/);
    expect(problems(topic({ extra: 'colour: red' }))).toMatch(/unknown key "colour"/);
    expect(problems(topic({ extra: 'title: again' }))).toMatch(/"title" is there twice/);
    expect(problems(topic().replace(/^keywords:.*\n/m, ''))).toMatch(/"keywords:" is missing/);
    expect(problems(topic().replace(/^stamp:.*\n/m, ''))).toMatch(/"stamp:" is missing/);
    expect(problems(topic({ id: 'Preview Window' }))).toMatch(/id "Preview Window" must be lower-case/);
    expect(problems(topic({ id: 'files' }))).toMatch(/id "files" doesn't match the file's name \(preview\.md\)/);
    expect(problems(topic({ kind: 'page' }))).toMatch(/kind "page" must be one of start, window, feature/);
    expect(problems(topic({ covers: [] }))).toMatch(/covers lists 0 files; it needs 1 to 12 \(a folder, written with a \/ at the end, counts as one\)/);
    expect(problems(topic({ covers: 'abcdefghijklm'.split('') }))).toMatch(/covers lists 13 files/);
    expect(problems(topic({ covers: 'abcdefghijkl'.split('') }))).toBe('');
    expect(problems(topic({ covers: ['web/src/win/control/', 'web/src/win/pages/ControlPage.tsx'] }))).toBe(''); // a folder ends in /
    expect(problems(topic({ covers: ['/srv/www/webapp/web/src/x.ts'] }))).toMatch(/must be a path from the repo's top folder/);
    expect(problems(topic({ covers: ['../shopping/x.ts'] }))).toMatch(/must be a path from the repo's top folder/);
    expect(problems(topic().replace('covers:\n', 'covers: web/src/a.ts\n'))).toMatch(/covers is a list/);
    expect(problems(topic({ keywords: ' , ' }))).toMatch(/keywords is empty/);
    expect(problems(topic({ screenshots: 'shots/v2-preview.png' }))).toMatch(/screenshots "shots\/v2-preview.png" must be a file name/);
    expect(problems(topic({ stamp: 'abc' }))).toMatch(/stamp "abc" isn't one the help check wrote: .*npm run help:stamp -- preview/);
    expect(problems(topic().replace('keywords:', '  - stray\nkeywords:'))).not.toMatch(/stray/); // still under covers
    expect(problems(topic().replace('kind: window', 'kind: window\n  - stray'))).toMatch(/"- stray" is a list line, but only covers is a list/);
    expect(problems(topic().replace('title: Preview window', 'title Preview window'))).toMatch(/"title Preview window" isn't "key: value"/);
  });

  it('what it can read of a broken file still shows: the title falls back to the first heading, the id to the file name', () => {
    const t = parseTopic('---\nkind: what\n---\n# Changes window\nText', 'changes');
    expect(t).toMatchObject({ id: 'changes', title: 'Changes window', kind: 'feature' });
    expect(t.problems.length).toBeGreaterThan(0);
  });

  it('a new stamp replaces only the stamp line, keeping everything else byte for byte', () => {
    const before = topic({ body: '# Preview window\nstamp: this line is text, not front matter\n' });
    const after = withStamp(before, 'ffffffffffff')!;
    expect(after.split('\n').filter((l, i) => l !== before.split('\n')[i])).toEqual(['stamp: ffffffffffff']);
    expect(after).toContain('stamp: this line is text, not front matter');
    const crlf = withStamp(before.replace(/\n/g, '\r\n'), '000000000000')!;
    expect(crlf).toContain('stamp: 000000000000\r\n---\r\n');
    expect(crlf.split('\r\n')).toHaveLength(before.split('\n').length);
    expect(withStamp('# no front matter', 'ffffffffffff')).toBeNull();
    expect(withStamp(topic().replace(/^stamp:.*\n/m, ''), 'ffffffffffff')).toBeNull();
  });

  it('a file that mixes Windows and Unix line ends keeps every line and each line\'s own ending', () => {
    // Windows line ends on the first line and on the line before "stamp:" only: once, that deleted the whole text.
    const lf = topic({ screenshots: 'v2-preview.png', body: '# Preview window\nShows a page.\n\n## Walkthrough\n1. Open it.\n' });
    const lines = lf.split('\n');
    const at = lines.findIndex((l) => l.startsWith('screenshots:'));
    const mixed = lines.map((l, i) => (i === 0 || i === at ? `${l}\r` : l)).join('\n');
    const after = withStamp(mixed, 'abcdefabcdef')!;
    expect(after).toBe(mixed.replace(/^stamp:$/m, 'stamp: abcdefabcdef'));
    expect(parseTopic(after, 'preview')).toMatchObject({ stamp: 'abcdefabcdef', body: parseTopic(mixed, 'preview').body, problems: [] });
    // Old Mac line ends (a lone CR) are lines too.
    const cr = lf.replace(/\n/g, '\r');
    expect(withStamp(cr, 'abcdefabcdef')).toBe(cr.replace('stamp:\r', 'stamp: abcdefabcdef\r'));
    // No closing "---": nothing to rewrite.
    expect(withStamp('---\nid: x\nstamp:\n# Body', 'abcdefabcdef')).toBeNull();
  });
});

describe('the glossary', () => {
  it('a term per "## " heading, its definition under it, an anchor from its words', () => {
    const g = parseGlossary('# Glossary\nThe words CodeWorks uses.\n\n## Worksheet\nA session\'s tab of [windows](help:windows).\n\n## To-do & plan\nThe checklist.\n\n## `tmux`\nKeeps sessions running.\n');
    expect(g.problems).toEqual([]);
    expect(g.title).toBe('Glossary');
    expect(g.intro).toBe('The words CodeWorks uses.');
    expect(g.terms.map((t) => [t.term, t.anchor])).toEqual([['Worksheet', 'worksheet'], ['To-do & plan', 'to-do-plan'], ['tmux', 'tmux']]);
    expect(g.terms[0].text).toBe('A session\'s tab of [windows](help:windows).');
  });

  it('front matter is skipped; two terms with one anchor, a term with no words, or no terms at all are problems', () => {
    expect(parseGlossary('---\nwho: x\n---\n## Tab\nA tab.').terms.map((t) => t.term)).toEqual(['Tab']);
    expect(parseGlossary('## Tab\nA.\n## tab\nB.').problems.join()).toMatch(/"tab" makes the same anchor as "Tab"/);
    expect(parseGlossary('## Tab\n\n## Pane\nA pane.').problems.join()).toMatch(/"Tab" has no definition/);
    expect(parseGlossary('# Glossary\nNothing yet.').problems.join()).toMatch(/no terms/);
  });
});

describe('links, anchors and screenshots', () => {
  it('help:, the glossary, the index, screenshots and web addresses; anything else is bad', () => {
    expect(parseHref('action:tour')).toEqual({ kind: 'action', name: 'tour' });
    expect(placeOf(parseHref('action:tour'))).toBeNull();
    expect(parseHref('action:other')).toEqual({ kind: 'bad', href: 'action:other' });
    expect(parseHref('help:files')).toEqual({ kind: 'topic', id: 'files' });
    expect(parseHref('help:files#walkthrough')).toEqual({ kind: 'topic', id: 'files', anchor: 'walkthrough' });
    expect(parseHref('help:glossary#design-board')).toEqual({ kind: 'glossary', anchor: 'design-board' });
    expect(parseHref('help:glossary')).toEqual({ kind: 'glossary' });
    expect(parseHref('help:index')).toEqual({ kind: 'index' });
    expect(parseHref('shot:v2-preview.png')).toEqual({ kind: 'shot', name: 'v2-preview.png' });
    expect(parseHref('https://claude.ai/settings/usage')).toEqual({ kind: 'external', url: 'https://claude.ai/settings/usage' });
    for (const bad of ['javascript:alert(1)', 'help:Files', 'help:files#Walk Through', 'shot:../secret.png', 'docs/PLAN.md', '/api/me', 'help:index#a', 'data:text/html,x']) {
      expect(parseHref(bad).kind).toBe('bad');
    }
    expect(parseHref('/third-party-notices.txt')).toEqual({ kind: 'external', url: '/third-party-notices.txt' });
    for (const bad of ['/etc/passwd', '/third-party-notices.txt?x', '/third-party-notices.txt#a', '/third-party-notices', '//third-party-notices.txt', '/Third-Party-Notices.txt']) {
      expect(parseHref(bad).kind).toBe('bad');
    }
    expect(placeOf(parseHref('help:files#walkthrough'))).toEqual({ topic: 'files', anchor: 'walkthrough' });
    expect(placeOf(parseHref('help:glossary#tab'))).toEqual({ topic: 'glossary', anchor: 'tab' });
    expect(placeOf(parseHref('https://x.y'))).toBeNull();
  });

  it('an address may hold balanced parentheses, so a bad one is still one link (and no stray bracket is left)', () => {
    expect(findLinks('[bad](javascript:alert(1)) then')).toEqual([{ text: 'bad', href: 'javascript:alert(1)', image: false, line: 1 }]);
    expect(plainText('[bad](javascript:alert(1)) then')).toBe('bad then');
  });

  it('finds links and pictures with their lines, never inside code', () => {
    const md = 'See [Files](help:files) and ![the window](shot:a.png "title").\n`[not](help:x)`\n```\n[nor](help:y)\n```\n[last](help:glossary#tab)';
    expect(findLinks(md)).toEqual([
      { text: 'Files', href: 'help:files', image: false, line: 1 },
      { text: 'the window', href: 'shot:a.png', image: true, line: 1 },
      { text: 'last', href: 'help:glossary#tab', image: false, line: 6 },
    ]);
    expect(findLinks('[x](help:x)', 40)[0].line).toBe(40); // counted from where the Markdown starts in its file
  });

  it('reads links as the page shows them: words wrapped onto the next line, list items, bold, tables, quotes', () => {
    // The page joins a paragraph's lines (and a list item's) before it looks for links, so the check does too.
    const md = [
      'Open the [Preview', 'window](help:previw#walkthru) and the [error', 'inbox](help:glossary#no-such-term).', '',
      '![The Preview window', 'with a page](shot:v2-preview.png)', '',
      '- an item that goes on', 'to [a link](help:files)', '',
      '**see [bold](help:bold)** and *[italic](help:italic)*; [**bold words**](help:label)', '',
      '| A | B |', '|---|---|', '| [cell](help:cell) | [two](help:two) | [not shown](help:extra) |', '',
      '> [quoted](help:quoted)',
    ].join('\n');
    expect(findLinks(md).map((l) => `${l.line}:${l.image ? '!' : ''}${l.href}`)).toEqual([
      '1:help:previw#walkthru', '2:help:glossary#no-such-term', '5:!shot:v2-preview.png', '9:help:files',
      '11:help:bold', '11:help:italic', '11:help:label', '15:help:cell', '15:help:two', '17:help:quoted',
    ]);
    // The screenshots plugin ships a wrapped picture too.
    expect(referencedShots([topic({ body: '# A\n![The Preview window\nwith a page](shot:v2-preview.png)' })], null)).toEqual(['v2-preview.png']);
    // A heading inside a list item or a quote is one the page shows, so a link to it works.
    expect(headings('- step\n\n  ### Inside a list\n> ## Quoted heading').map((h) => h.anchor)).toEqual(['inside-a-list', 'quoted-heading']);
  });

  it('headings and their anchors; slugs are lower case with dashes', () => {
    expect(headings('# Files window\n## What **each** part does\n```\n# not one\n```\n### `Save` and Undo')).toEqual([
      { level: 1, text: 'Files window', anchor: 'files-window', line: 1 },
      { level: 2, text: 'What each part does', anchor: 'what-each-part-does', line: 2 },
      { level: 3, text: 'Save and Undo', anchor: 'save-and-undo', line: 6 },
    ]);
    expect(['Claude Code', 'To-do & plan', 'CLAUDE.md', '  Ünïcode  ', 'E2E']).toEqual(['Claude Code', 'To-do & plan', 'CLAUDE.md', '  Ünïcode  ', 'E2E']);
    expect(['Claude Code', 'To-do & plan', 'CLAUDE.md', '  Ünïcode  ', 'E2E'].map(slug)).toEqual(['claude-code', 'to-do-plan', 'claude-md', 'unicode', 'e2e']);
  });

  it('the screenshots Help uses: pictures in the topics and the glossary, and the topics\' screenshots lists', () => {
    const a = topic({ screenshots: 'v2-files.png', body: '# A\n![x](shot:v2-preview.png) ![y](https://e.com/a.png) `![z](shot:code.png)`' });
    expect(referencedShots([a, 'not a topic ![w](shot:loose.png)'], '## Tab\n![t](shot:tab.png)')).toEqual(['loose.png', 'tab.png', 'v2-files.png', 'v2-preview.png']);
  });
});

describe('contents, index and search', () => {
  const files = {
    './topics/preview.md': topic(),
    './topics/files.md': topic({ id: 'files', title: 'Files window', keywords: 'editor, port', body: '# Files window\nEdit files. The port is not here.' }),
    './topics/start.md': topic({ id: 'start', title: 'Start here', kind: 'start', keywords: 'overview', body: '# Start here\nWelcome.' }),
    './topics/zeta.md': topic({ id: 'zeta', title: 'Zeta feature', kind: 'feature', keywords: 'last', body: '# Zeta feature\nNot in the manifest.' }),
    './topics/alpha.md': topic({ id: 'alpha', title: 'Alpha window', kind: 'window', keywords: 'first', body: '# Alpha\nNot in the manifest either.' }),
    './topics/glossary.md': topic({ id: 'glossary', title: 'Not allowed', kind: 'feature' }),
  };
  const glossary = '# Glossary\n## Worksheet\nA tab of windows.\n## Port\nA number a server listens on.\n## 2FA\nTwo steps.';
  const c = buildContent(files, glossary, { 'v2-preview.png': '/assets/v2-preview-123.png' });

  it('groups as the manifest says, in its order; topics it doesn\'t list come after, under their own kind; Help\'s own ids are skipped', () => {
    expect(c.groups.map((g) => [g.label, g.topics.map((t) => t.id)])).toEqual([['Start here', ['start']], ['Windows', ['preview', 'files', 'alpha']], ['Features', ['zeta']]]);
    expect(c.byId.has('glossary')).toBe(false);
    expect(c.shots['v2-preview.png']).toBe('/assets/v2-preview-123.png');
  });

  it('the index: every title, keyword and term, A to Z, the same words one entry with each place', () => {
    const letters = c.index.map((l) => l.letter);
    expect(letters).toEqual([...letters].sort((a, b) => (a === '#' ? 1 : b === '#' ? -1 : a.localeCompare(b))));
    expect(letters.at(-1)).toBe('#'); // "2FA"
    const entry = (label: string) => c.index.flatMap((l) => l.entries).find((e) => e.label === label);
    expect(entry('Port')!.targets).toEqual([
      { kind: 'topic', id: 'files', label: 'Files window' }, { kind: 'topic', id: 'preview', label: 'Preview window' }, { kind: 'glossary', id: 'port', label: 'Glossary' },
    ]);
    expect(entry('Preview window')!.targets).toEqual([{ kind: 'topic', id: 'preview', label: 'Preview window' }]);
    expect(entry('dev server')!.targets[0].id).toBe('preview');
    expect(entry('Worksheet')!.targets).toEqual([{ kind: 'glossary', id: 'worksheet', label: 'Glossary' }]);
    expect(c.index.find((l) => l.letter === 'P')!.entries.map((e) => e.label)).toEqual(['Port', 'Preview window']);
  });

  it('a title beats a keyword for the words shown, and the topic of that title is linked first', () => {
    const idx = buildIndex([{ id: 'a', title: 'Zed', keywords: ['tabs'] }, { id: 'b', title: 'Tabs', keywords: [] }], []);
    expect(idx.find((l) => l.letter === 'T')!.entries).toEqual([{ label: 'Tabs', targets: [{ kind: 'topic', id: 'b', label: 'Tabs' }, { kind: 'topic', id: 'a', label: 'Zed' }] }]);
  });

  it('search: results with every word first, then those with some; titles count most, then keywords, then the text; glossary terms too', () => {
    expect(searchHelp('', c.topics)).toEqual([]);
    const port = searchHelp('port', c.topics, c.glossary!.terms);
    expect(port.map((h) => `${h.kind}:${h.id}`)).toEqual(['glossary:port', 'topic:files', 'topic:preview']);
    expect(searchHelp('preview window', c.topics).map((h) => [h.id, h.partial])).toEqual([['preview', false], ['files', true], ['alpha', true]]);
    expect(searchHelp('preview zebra', c.topics).map((h) => [h.id, h.partial])).toEqual([['preview', true]]);
    expect(searchHelp('zebra', c.topics)).toEqual([]);
    expect(searchHelp('WELCOME', c.topics).map((h) => h.id)).toEqual(['start']);
    expect(searchHelp('files', c.topics)[0].id).toBe('files'); // its title, over the text of others
  });

  it('search: a word counts where a word starts, other forms of it count, and the small words of a question needn\'t be found', () => {
    const t = buildContent({
      './topics/signin.md': topic({ id: 'signin', title: 'Signing in', kind: 'start', keywords: 'sign in, log in, password', body: '# Signing in\nType the password. Log in again after a day away.' }),
      './topics/logcat.md': topic({ id: 'logcat', title: 'Logcat window', keywords: 'log, android log', body: '# Logcat window\nThe phone\'s log, live.' }),
      './topics/notepad.md': topic({ id: 'notepad', title: 'Notepad window', keywords: 'notes', body: '# Notepad window\nA dialog opens. It shows your notes.' }),
      './topics/permissions.md': topic({ id: 'permissions', title: 'Permissions', kind: 'feature', keywords: 'allow, stop claude', body: '# Permissions\nWhat Claude may do.' }),
      './topics/phone.md': topic({ id: 'phone', title: 'Phone window', keywords: 'force stop, install', body: '# Phone window\nStop an app. Claude can read its log.' }),
      './topics/preview.md': topic({ keywords: 'dev server, blank preview', body: '# Preview window\nShows a page your dev server serves.\n\n## How to open it\nAdd window › Preview.' }),
    }, null).topics;
    const ids = (q: string) => searchHelp(q, t).map((h) => h.id);
    expect(ids('log in')[0]).toBe('signin'); // "in" is a small word; "log in" is its keyword
    expect(ids('log')).not.toContain('notepad'); // "dialog" holds "log", but not where a word starts
    expect(ids('log')).toContain('logcat');
    expect(ids('how do i stop claude')[0]).toBe('permissions'); // the keyword "stop claude" is in the question
    expect(ids('why is the preview blank')).toEqual(['preview']);
    expect(ids('showing notes')[0]).toBe('notepad'); // "shows", "notes"
    expect(ids('showing').sort()).toEqual(['notepad', 'preview']); // "It shows your notes", "Shows a page": other forms of the word
    expect(ids('notes')).toEqual(['notepad']);
    expect(ids('how')).toEqual(['preview']); // nothing but small words: then they are looked for ("How to open it")
    expect(searchHelp('Why?', t)).toEqual([]);
  });

  it('snippets are a short piece around the first word found, cut at spaces', () => {
    const text = `${'word '.repeat(60)}the target is here ${'more '.repeat(60)}`;
    const s = snippet(text, ['target'], 60);
    expect(s).toMatch(/^… .*target is here.* …$/);
    expect(s.length).toBeLessThan(80);
    expect(snippet('short text', ['nothing'])).toBe('short text');
  });

  it('plain text for search keeps the words and drops the marks', () => {
    expect(plainText('# Title\n- **Bold** [link](help:x) `code`\n| a | b |\n|---|---|\n> quote\n![pic](shot:a.png)')).toBe('Title\nBold link code\na   b\nquote\npic');
  });
});

describe('the manifest', () => {
  it('every topic Help must have is a file in the topics folder, each is listed once, in three groups', () => {
    // Read from the topic files and the window list, never a count or a list written here: a new topic or window kind edits neither.
    const files = fs.readdirSync(path.join(import.meta.dirname, 'topics')).filter((n) => n.endsWith('.md')).map((n) => n.slice(0, -3)).sort();
    const missing = REQUIRED_IDS.filter((id) => !files.includes(id) && topicHere(id));
    expect(missing, `the manifest names these, which have no topic file: ${missing.join(', ')}`).toEqual([]);
    expect(REQUIRED_IDS.length).toBeGreaterThan(0);
    expect(new Set(REQUIRED_IDS).size).toBe(REQUIRED_IDS.length);
    expect(GROUPS.map((g) => g.label)).toEqual(['Start here', 'Windows', 'Features']);
    expect(manifestPlace(REQUIRED_IDS[0])).toEqual({ group: 'start', order: 0 });
    expect(manifestPlace('nope')).toBeNull();
  });

  it('a window kind\'s topic says kind: window, and so shows under Windows whether or not the manifest lists it', () => {
    // A topic the manifest doesn't name still shows (after the listed ones of its kind), so the only ones to refuse are
    // a window kind's topic that isn't kind: window (it would land under Features).
    const dir = path.join(import.meta.dirname, 'topics');
    const src = fs.readFileSync(path.join(import.meta.dirname, '../win/viewKinds.ts'), 'utf8');
    for (const k of viewKinds(src).filter(topicHere)) {
      const t = parseTopic(fs.readFileSync(path.join(dir, `${k}.md`), 'utf8'), k);
      expect(t.kind, `${k}.md is a window kind's topic`).toBe('window');
    }
    const c = buildContent(Object.fromEntries(fs.readdirSync(dir).filter((n) => n.endsWith('.md')).map((n) => [`./topics/${n}`, fs.readFileSync(path.join(dir, n), 'utf8')])), null);
    for (const k of viewKinds(src).filter(topicHere)) expect(c.byId.get(k)?.group, `${k} shows under Windows`).toBe('window');
  });

  it('a window kind is never listed under another group (it needs no line at all), and the Future ideas window keeps its place', () => {
    for (const k of Object.keys(VIEWS)) { const p = manifestPlace(k); if (p) expect(p.group, k).toBe('window'); }
    expect(MANIFEST.window).toContain('ideas');
  });

  it('the help check reads the window kinds from viewKinds.ts exactly as the app has them', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '../win/viewKinds.ts'), 'utf8');
    expect(viewKinds(src)).toEqual(Object.keys(VIEWS));
    expect(viewKinds("export const VIEWS = {\n  'a-b': { label: 'A', color: '#000' },\n  c: { label: 'C' },\n} as const;")).toEqual(['a-b', 'c']);
    expect(viewKinds("export const VIEWS = {\n  a: { label: 'A', color: '#000' },\n} as const;\nexport const HOME_VIEWS: R = IS_CLEAN ? ({} as R) : ({\n  // note\n  h: { label: 'H', color: '#000' },\n} as const);")).toEqual(['a', 'h']);
    expect(viewKinds('const nothing = 1;')).toEqual([]);
  });

  it('every tab of the top menu bar has its topic, and the help check reads the tabs from tabs.ts exactly as the app has them', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '../win/tabs.ts'), 'utf8');
    expect(tabIds(src)).toEqual(TABS.map((t) => t.id));
    expect(tabIds("export const TABS: X = [\n  { id: 'a', label: 'A' }, { id: \"b-c\", label: 'B' }, // note\n];")).toEqual(['a', 'b-c']);
    expect(tabIds('const nothing = 1;')).toEqual([]);
    for (const t of TABS) expect(REQUIRED_IDS).toContain(TAB_TOPICS[t.id]);
    expect(TAB_TOPICS.control).toBe('control');
    expect(TAB_TOPICS.help).toBe('help');
  });

  it('what no topic covers on purpose (NOT_IN_HELP) is there, in a watched folder, and never covered by a topic\'s folder by mistake', () => {
    const repo = path.join(import.meta.dirname, '../../..');
    for (const [p, why] of Object.entries(NOT_IN_HELP)) {
      expect(fs.existsSync(path.join(repo, p)), p).toBe(true);
      expect(WATCHED.some((w) => p.startsWith(w)), p).toBe(true);
      expect(why.length).toBeGreaterThan(5);
    }
    expect(WATCHED.every((w) => w.endsWith('/') && fs.statSync(path.join(repo, w)).isDirectory())).toBe(true);
    // No topic covers what NOT_IN_HELP says no topic describes: as a file, inside a covered folder, or as a folder holding it.
    const dir = path.join(import.meta.dirname, 'topics');
    const covers = fs.readdirSync(dir).filter((n) => n.endsWith('.md'))
      .flatMap((n) => parseTopic(fs.readFileSync(path.join(dir, n), 'utf8'), n.slice(0, -3)).covers.map((c) => [n, c] as const));
    expect(covers.length).toBeGreaterThan(0);
    const overlap = (c: string, e: string) => c === e || (c.endsWith('/') && e.startsWith(c)) || (e.endsWith('/') && c.startsWith(e));
    for (const e of Object.keys(NOT_IN_HELP)) for (const [n, c] of covers) expect(overlap(c, e), `${n} covers ${c}, but NOT_IN_HELP lists ${e}`).toBe(false);
  });

  it('the whole app\'s code is watched: the web app, the server, the bridge mod, the skills pack and the editor extension', () => {
    expect([...WATCHED].sort()).toEqual(['extensions/codeworks-editor/src/', 'mods/codeworks-bridge/', 'mods/codeworks-skills/', 'server/src/', 'web/src/']);
  });

  it('the code behind what a topic states is in that topic\'s covers, so changing it makes the topic out of date (the reviews\' cases)', () => {
    // Each file, and the topics that state what it decides. The final review of integrate/oct13 changed each of these
    // (a limit, a wait, which devices get screens, the phone layout's tabs and keys) and the help check still passed.
    const STATED: ReadonlyArray<[file: string, topics: string[], what: string]> = [
      ['server/src/lib/db.ts', ['activity', 'timeline'], 'events are kept 30 days (EventStore.prune)'],
      ['web/src/store/app.ts', ['activity', 'activity-page', 'timeline'], 'the newest 3,000 events, 500 after a reload'],
      ['web/src/win/screens/protocol.ts', ['screens'], 'the waits (4 s, 3 s, a minute, 10 s) and two extra screens'],
      ['web/src/win/screens/bus.ts', ['screens', 'start'], 'no screens on phones and tablets'],
      ['web/src/shell/MobileShell.tsx', ['phone-page'], 'the phone layout\'s tabs along the bottom'],
      ['web/src/panels/registry.ts', ['phone-page', 'clipboard'], 'the phone layout\'s panels (no Clipboard list)'],
      ['web/src/panels/Composer/index.tsx', ['shortcuts'], 'the Prompt tab\'s keys'],
      ['web/src/panels/Dashboard/dashboard.css', ['activity', 'activity-page'], 'the Activity feed\'s chips, on the desktop too'],
      ['server/src/services/browser.ts', ['clipboard'], 'the Browser window\'s page takes at most 100,000 characters'],
      ['web/src/win/parts/BrowserView.tsx', ['clipboard'], 'longer text is copied instead'],
      ['tools/android/cw-android-publish', ['android', 'builds'], 'gradle.log\'s 2,000 lines, the newest 10 builds'],
      ['server/src/lib/prompt.ts', ['permissions', 'question-cards'], 'the server re-reads the choices before a key'],
      ['web/src/win/parts/options.ts', ['permissions', 'question-cards'], 'the choices, Cancel, the trust question'],
      ['server/src/routes/mod.ts', ['design', 'timeline'], '/cw-board makes a blank board; /cw-note pins a note'],
      ['server/src/services/contextGauge.ts', ['sessions'], 'the context gauge\'s zones'],
      ['server/src/services/browserProxy.ts', ['browser'], 'the ports the Browser window refuses'],
      // Found by reading each topic's numbers and quoted texts against the files it covers, after that review.
      ['web/src/win/pages/Workbook.tsx', ['screens'], 'the messages a screen shows, Move to\'s question'],
      ['web/src/App.tsx', ['sessions', 'start'], 'the phone layout below 600 pixels'],
      ['web/src/shell/Overlays.tsx', ['sessions', 'installed-app'], 'the count in the window title; no sound on the PC'],
      ['web/src/win/theme.ts', ['start', 'settings'], 'Automatic text size: 120% on the 49-inch monitor'],
      ['server/src/routes/sessions.ts', ['permissions'], 'the server checks the question again before a key'],
      ['server/src/routes/auth.ts', ['settings', 'signin'], 'the Change password card\'s messages'],
      ['web/src/panels/Settings/index.tsx', ['settings', 'signin'], 'the Change password card'],
      ['server/src/lib/normalize.ts', ['activity', 'timeline', 'status'], 'what a step\'s row says ("Prompt: …", "Stopped with an error: …")'],
      ['web/src/win/parts/actions.ts', ['timeline', 'errors'], '"just now", "5 min ago", "yesterday"'],
      ['server/src/services/android/apps.ts', ['builds', 'errors'], 'a failed build in the Error inbox'],
      ['server/src/services/android/logcat.ts', ['logcat', 'errors'], 'crashes caught, the last 300 lines'],
      ['web/src/win/parts/android.ts', ['top-bar'], 'the Debugging ON badge\'s text'],
      ['web/src/win/parts/PhoneView.tsx', ['phone', 'android', 'logcat'], 'the Phone window\'s buttons'],
      ['web/src/win/parts/QuestionCard.tsx', ['question-cards', 'interview'], 'the question card'],
      ['web/src/win/parts/ContextGauge.tsx', ['handoff'], '"CodeWorks: context nearly full", Compact now'],
    ];
    const dir = path.join(import.meta.dirname, 'topics');
    const coversOf = (id: string) => parseTopic(fs.readFileSync(path.join(dir, `${id}.md`), 'utf8'), id).covers;
    const covered = (file: string, covers: readonly string[]) => covers.some((c) => c === file || (c.endsWith('/') && file.startsWith(c)));
    for (const [file, topics, what] of STATED) {
      for (const id of topics.filter(topicHere)) expect(covered(file, coversOf(id)), `${id}.md states ${what}, so it covers ${file}`).toBe(true);
      expect(Object.keys(NOT_IN_HELP).some((e) => e === file || (e.endsWith('/') && file.startsWith(e))), `${file} isn't plumbing`).toBe(false);
    }
  });

  it('Help for this window on a window of a kind this build doesn\'t know lands on a heading the windows topic has', () => {
    const text = fs.readFileSync(path.join(import.meta.dirname, 'topics/windows.md'), 'utf8');
    expect(NEWER_WINDOW_HELP.topic).toBe('windows');
    expect(headings(parseTopic(text, 'windows').body).map((h) => h.anchor)).toContain(NEWER_WINDOW_HELP.anchor);
    expect(windowHelp('files', true)).toEqual({ topic: 'files' });
    expect(windowHelp('gadget', false)).toEqual(NEWER_WINDOW_HELP);
  });
});
