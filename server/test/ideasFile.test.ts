import { describe, it, expect } from 'vitest';
import { BadChange, StaleIdea, template, changeIdeas, readIdeas, readNote, type Idea, type IdeaAt, type IdeaChange, type IdeaGroup } from '../src/lib/ideasFile.js';
import { expectFast } from './helpers/timing.js';

// The Future ideas list's file, <project>/.codeworks/ideas.md: read tolerantly, changed
// only by operations applied to the text as it is, and every line a change doesn't touch written back as it was.

const NOW = new Date(2026, 9, 13, 14, 5); // 2026-10-13, this box's time
const lines = (...l: string[]) => l.join('\n') + '\n';
const change = (text: string | null, c: IdeaChange) => changeIdeas(text, c, NOW);
/** Aim at the idea at `index` of `group` as the window sees it now. */
const at = (text: string, group: IdeaGroup, index: number): IdeaAt => ({ group, index, key: readIdeas(text)[group][index].key });
const titles = (text: string, group: IdeaGroup = 'mine') => readIdeas(text)[group].map((i) => i.title);

/** A file as Claude might leave it: notes in several styles, an idea without one, both lists, a section of its own. */
const SAMPLE = lines(
  '<!-- how this file works -->',
  '',
  '# Future ideas',
  '',
  '## Drag a window to the other monitor',
  '_Added 2026-10-13 by the owner · about 2 to 3 hours_',
  '',
  'Today a window moves with its menu › Move to.',
  'Docking there: about 1 hour more.',
  '',
  '## Dark mode for the board',
  '*Added by Claude on 2026-10-12*',
  '',
  '## Read aloud faster',
  'No note line here, just details.',
  '',
  '# Done',
  '',
  '## Old thing',
  'Shipped 2026-10-01.',
  '',
  "# Claude's suggestions",
  '',
  '## Keyboard shortcut for Add window',
  '_Suggested 2026-10-13 by Claude · about 30 minutes_',
  '',
  'Ctrl+Shift+N opens the Add window menu.',
  '',
  '## Show the plan meter on the tab',
  '_Suggested 2026-10-13 by Claude_',
);

describe('reading the file', () => {
  it('a missing or empty file is an empty list', () => {
    for (const t of [null, '', '\n\n', template()]) expect(readIdeas(t)).toEqual({ mine: [], suggested: [], other: [], loose: null, stray: null });
  });

  it("the owner's list in order, Claude's suggestions apart, other sections named but not shown", () => {
    const r = readIdeas(SAMPLE);
    expect(r.mine.map((i) => i.title)).toEqual(['Drag a window to the other monitor', 'Dark mode for the board', 'Read aloud faster']);
    expect(r.suggested.map((i) => i.title)).toEqual(['Keyboard shortcut for Add window', 'Show the plan meter on the tab']);
    expect(r.other).toEqual(['Done']);
    expect(r.mine[0]).toMatchObject({
      note: 'Added 2026-10-13 by the owner · about 2 to 3 hours', by: 'the owner', added: '2026-10-13', kept: null, size: 'about 2 to 3 hours',
      details: 'Today a window moves with its menu › Move to.\nDocking there: about 1 hour more.',
    });
    expect(r.mine[1]).toMatchObject({ note: 'Added by Claude on 2026-10-12', by: 'Claude', added: '2026-10-12', size: null, details: '' });
    expect(r.mine[2]).toMatchObject({ note: '', by: null, added: null, size: null, details: 'No note line here, just details.' });
    expect(r.suggested[0]).toMatchObject({ by: 'Claude', added: '2026-10-13', size: 'about 30 minutes', details: 'Ctrl+Shift+N opens the Add window menu.' });
    expect(new Set([...r.mine, ...r.suggested].map((i) => i.key)).size).toBe(5);
    for (const i of [...r.mine, ...r.suggested]) expect(i.key).toMatch(/^[0-9a-f]{16}$/);
  });

  it('ideas before any "# " heading are his list; headings in code blocks and comments are text; "## Title ##" is Title', () => {
    const t = lines(
      '## First',
      'Some text',
      '```',
      '## not an idea (in a code block)',
      '# nor a section',
      '```',
      '<!--',
      '## not one either (in a comment)',
      '-->',
      '## C# build ##',
      '### a sub-heading is part of the details',
      '#hashtag is text too',
    );
    const r = readIdeas(t);
    expect(r.mine.map((i) => i.title)).toEqual(['First', 'C# build']);
    expect(r.mine[0].details).toBe('Some text\n```\n## not an idea (in a code block)\n# nor a section\n```\n<!--\n## not one either (in a comment)\n-->');
    expect(r.mine[1].details).toBe('### a sub-heading is part of the details\n#hashtag is text too');
  });

  it('Windows line endings, a byte order mark and no newline at the end read the same', () => {
    const crlf = '\uFEFF' + SAMPLE.replace(/\n/g, '\r\n').replace(/\r\n$/, '');
    const a = readIdeas(SAMPLE), b = readIdeas(crlf);
    expect(b).toEqual(a);
  });

  it('notes: who, when, kept, and the size; a first line that only looks like one stays in the details', () => {
    expect(readNote('Suggested 2026-10-12 by Claude, kept 2026-10-13 · about 1 hour')).toMatchObject({ by: 'Claude', added: '2026-10-12', kept: '2026-10-13', size: 'about 1 hour' });
    expect(readNote('Added 2026-10-13 by Sam · Size: small')).toMatchObject({ by: 'Sam', added: '2026-10-13', size: 'small' });
    expect(readNote('Size: half a day')).toMatchObject({ by: null, added: null, size: 'half a day', head: null });
    const r = readIdeas(lines('## Speech', 'Added support for more voices would be nice.'));
    expect(r.mine[0]).toMatchObject({ note: '', details: 'Added support for more voices would be nice.' });
  });
});

describe('changing the file', () => {
  it('add to a missing file: the file explains itself, his list, the idea with its note, then the suggestions heading', () => {
    const t = change(null, { op: 'add', title: '  Drag a window\n to the other monitor ', details: 'Basic version first.\r\nThen docking.\n\n', size: 'about 2 to 3 hours' });
    expect(t.startsWith(template().split('# Future ideas')[0])).toBe(true);
    expect(t).toContain(lines(
      '# Future ideas',
      '',
      '## Drag a window to the other monitor',
      '_Added 2026-10-13 by the owner · about 2 to 3 hours_',
      '',
      'Basic version first.',
      'Then docking.',
      '',
      "# Claude's suggestions",
    ));
    expect(readIdeas(t).mine).toMatchObject([{ title: 'Drag a window to the other monitor', by: 'the owner', added: '2026-10-13', size: 'about 2 to 3 hours', details: 'Basic version first.\nThen docking.' }]);
    // An empty file is treated as a missing one; no size and no details make a short idea.
    expect(change('\n', { op: 'add', title: 'Second' })).toContain('## Second\n_Added 2026-10-13 by the owner_\n\n# Claude');
  });

  it('add goes to the end of his list, before the sections after it; every other line stays as it was', () => {
    const t = change(SAMPLE, { op: 'add', title: 'New one', details: 'Why: because.' });
    expect(titles(t)).toEqual(['Drag a window to the other monitor', 'Dark mode for the board', 'Read aloud faster', 'New one']);
    expect(t).toBe(SAMPLE.replace('No note line here, just details.\n\n# Done', 'No note line here, just details.\n\n## New one\n_Added 2026-10-13 by the owner_\n\nWhy: because.\n\n# Done'));
    // A file without his heading (only Claude's suggestions): his list is started first.
    const only = lines("# Claude's suggestions", '', '## A suggestion', '_Suggested 2026-10-13 by Claude_');
    expect(change(only, { op: 'add', title: 'Mine' })).toBe(lines('# Future ideas', '', '## Mine', '_Added 2026-10-13 by the owner_', '', "# Claude's suggestions", '', '## A suggestion', '_Suggested 2026-10-13 by Claude_'));
  });

  it('edit writes only what changed; the same values change nothing', () => {
    expect(change(SAMPLE, { op: 'edit', at: at(SAMPLE, 'mine', 0), title: 'Drag a window to the other monitor', details: 'Today a window moves with its menu › Move to.\nDocking there: about 1 hour more.', size: 'about 2 to 3 hours' })).toBe(SAMPLE);
    const t = change(SAMPLE, { op: 'edit', at: at(SAMPLE, 'mine', 0), title: 'Drag windows between monitors', details: 'Just the basic version.', size: 'about 2 hours' });
    expect(t).toBe(SAMPLE.replace(
      '## Drag a window to the other monitor\n_Added 2026-10-13 by the owner · about 2 to 3 hours_\n\nToday a window moves with its menu › Move to.\nDocking there: about 1 hour more.\n',
      '## Drag windows between monitors\n_Added 2026-10-13 by the owner · about 2 hours_\n\nJust the basic version.\n',
    ));
    // The note's who and when stay as Claude wrote them; a size goes after them. No note yet: one with the size only.
    expect(change(SAMPLE, { op: 'edit', at: at(SAMPLE, 'mine', 1), title: 'Dark mode for the board', details: '', size: 'a day' })).toContain('## Dark mode for the board\n*Added by Claude on 2026-10-12 · a day*\n');
    const sized = change(SAMPLE, { op: 'edit', at: at(SAMPLE, 'mine', 2), title: 'Read aloud faster', details: 'No note line here, just details.', size: 'small' });
    expect(sized).toContain('## Read aloud faster\n_Size: small_\nNo note line here, just details.\n');
    expect(readIdeas(sized).mine[2]).toMatchObject({ size: 'small', details: 'No note line here, just details.' });
    // Clearing the size takes it off the note.
    expect(change(SAMPLE, { op: 'edit', at: at(SAMPLE, 'mine', 0), title: 'Drag a window to the other monitor', details: readIdeas(SAMPLE).mine[0].details, size: '' })).toContain('_Added 2026-10-13 by the owner_\n');
  });

  it('remove takes the idea out with its blank lines; the last idea of the file takes the blank lines before it', () => {
    const t = change(SAMPLE, { op: 'remove', at: at(SAMPLE, 'mine', 1) });
    expect(t).toBe(SAMPLE.replace('## Dark mode for the board\n*Added by Claude on 2026-10-12*\n\n', ''));
    const two = lines('# Future ideas', '', '## A', 'a', '', '## B', 'b', '');
    expect(change(two, { op: 'remove', at: at(two, 'mine', 1) })).toBe(lines('# Future ideas', '', '## A', 'a'));
    expect(change(two, { op: 'remove', at: at(two, 'mine', 0) })).toBe(lines('# Future ideas', '', '## B', 'b', ''));
  });

  it('move up and down trade places with the neighbour; the blank lines and headings between them stay put', () => {
    const t = change(SAMPLE, { op: 'move', at: at(SAMPLE, 'mine', 2), dir: 'up' });
    expect(titles(t)).toEqual(['Drag a window to the other monitor', 'Read aloud faster', 'Dark mode for the board']);
    expect(t).toBe(SAMPLE.replace(
      '## Dark mode for the board\n*Added by Claude on 2026-10-12*\n\n## Read aloud faster\nNo note line here, just details.\n',
      '## Read aloud faster\nNo note line here, just details.\n\n## Dark mode for the board\n*Added by Claude on 2026-10-12*\n',
    ));
    expect(change(t, { op: 'move', at: at(t, 'mine', 1), dir: 'down' })).toBe(SAMPLE);
    // Across a heading: the idea goes into the section above, the heading stays between them.
    const split = lines('## Loose idea', '', '# Future ideas', '', '## Under the heading', 'x');
    expect(change(split, { op: 'move', at: at(split, 'mine', 1), dir: 'up' })).toBe(lines('## Under the heading', 'x', '', '# Future ideas', '', '## Loose idea'));
    expect(() => change(SAMPLE, { op: 'move', at: at(SAMPLE, 'mine', 0), dir: 'up' })).toThrow(BadChange);
    expect(() => change(SAMPLE, { op: 'move', at: at(SAMPLE, 'mine', 2), dir: 'down' })).toThrow(BadChange);
  });

  it("keep moves Claude's suggestion to the end of his list, noted as Claude's and when he kept it; drop takes it out", () => {
    const t = change(SAMPLE, { op: 'keep', at: at(SAMPLE, 'suggested', 0) });
    expect(titles(t)).toEqual(['Drag a window to the other monitor', 'Dark mode for the board', 'Read aloud faster', 'Keyboard shortcut for Add window']);
    expect(titles(t, 'suggested')).toEqual(['Show the plan meter on the tab']);
    expect(readIdeas(t).mine[3]).toMatchObject({ note: 'Suggested 2026-10-13 by Claude, kept 2026-10-13 · about 30 minutes', by: 'Claude', kept: '2026-10-13', size: 'about 30 minutes', details: 'Ctrl+Shift+N opens the Add window menu.' });
    expect(t).toContain('No note line here, just details.\n\n## Keyboard shortcut for Add window\n_Suggested 2026-10-13 by Claude, kept 2026-10-13 · about 30 minutes_\n\nCtrl+Shift+N opens the Add window menu.\n\n# Done\n\n## Old thing\nShipped 2026-10-01.\n');
    const d = change(t, { op: 'drop', at: at(t, 'suggested', 0) });
    expect(readIdeas(d).suggested).toEqual([]);
    expect(d.endsWith("# Claude's suggestions\n")).toBe(true);
    // A suggestion without a note gets one when kept.
    const bare = lines("# Claude's suggestions", '', '## Bare', 'just text');
    expect(change(bare, { op: 'keep', at: at(bare, 'suggested', 0) })).toBe(lines('# Future ideas', '', '## Bare', '_Suggested by Claude, kept 2026-10-13_', 'just text', '', "# Claude's suggestions"));
  });

  it('a change aimed at an idea that changed or moved meanwhile is refused; so is one for the wrong list', () => {
    const seen = at(SAMPLE, 'mine', 1);
    const edited = SAMPLE.replace('## Dark mode for the board', '## Dark mode for the board and the menus');
    expect(() => change(edited, { op: 'remove', at: seen })).toThrow(StaleIdea);
    const inserted = SAMPLE.replace('# Future ideas\n', '# Future ideas\n\n## Claude put one on top\n');
    expect(() => change(inserted, { op: 'edit', at: seen, title: 'x' })).toThrow(StaleIdea);
    expect(() => change(SAMPLE, { op: 'move', at: { ...seen, index: 7 }, dir: 'up' })).toThrow(StaleIdea);
    expect(() => change(null, { op: 'drop', at: at(SAMPLE, 'suggested', 0) })).toThrow(StaleIdea);
    expect(() => change(SAMPLE, { op: 'remove', at: at(SAMPLE, 'suggested', 0) })).toThrow(BadChange);
    expect(() => change(SAMPLE, { op: 'drop', at: seen })).toThrow(BadChange);
    expect(() => change(SAMPLE, { op: 'keep', at: seen })).toThrow(BadChange);
    expect(() => change(SAMPLE, { op: 'move', at: at(SAMPLE, 'suggested', 0), dir: 'down' })).toThrow(BadChange);
    // Claude's own edit elsewhere doesn't get in the way: the change applies, and that edit stays.
    const claude = SAMPLE.replace('Shipped 2026-10-01.', 'Shipped 2026-10-01, Claude added this line.');
    expect(change(claude, { op: 'remove', at: seen })).toContain('Claude added this line.');
  });

  it('refuses no title, and over-long fields', () => {
    expect(() => change(SAMPLE, { op: 'add', title: '  \n ' })).toThrow(BadChange);
    expect(() => change(SAMPLE, { op: 'add', title: 'x'.repeat(201) })).toThrow(BadChange);
    expect(() => change(SAMPLE, { op: 'add', title: 'ok', size: 'x'.repeat(81) })).toThrow(BadChange);
    expect(() => change(SAMPLE, { op: 'add', title: 'ok', details: 'x'.repeat(20_001) })).toThrow(BadChange);
  });

  it('details can never start a new idea or swallow the ones after it', () => {
    const t = change(SAMPLE, { op: 'add', title: 'Tricky', details: '# Not a section\n## Not an idea\n### fine as it is\n```sh\n# a shell comment' });
    expect(t).toContain('## Tricky\n_Added 2026-10-13 by the owner_\n\n\\# Not a section\n\\## Not an idea\n### fine as it is\n```sh\n# a shell comment\n```\n\n# Done');
    const r = readIdeas(t);
    expect(r.mine.map((i) => i.title)).toEqual(['Drag a window to the other monitor', 'Dark mode for the board', 'Read aloud faster', 'Tricky']);
    expect(r.mine[3].details).toBe('# Not a section\n## Not an idea\n### fine as it is\n```sh\n# a shell comment\n```');
    expect(r.other).toEqual(['Done']);
    expect(r.suggested).toHaveLength(2);
    // Saved again unchanged, it is the same text.
    expect(change(t, { op: 'edit', at: at(t, 'mine', 3), title: 'Tricky', details: r.mine[3].details })).toBe(t);
    const c = change(SAMPLE, { op: 'add', title: 'Comment', details: '<!-- left open' });
    expect(readIdeas(c).other).toEqual(['Done']);
    expect(c).toContain('<!-- left open\n-->\n');
  });

  it('titles that end in "#" read back the same', () => {
    for (const title of ['Fix the C# build', 'Support #', '#']) {
      const t = change(null, { op: 'add', title });
      expect(readIdeas(t).mine[0].title).toBe(title);
    }
  });

  it('Windows line endings stay; new lines use them; a file without a newline at the end keeps it so; the byte order mark stays', () => {
    const crlf = SAMPLE.replace(/\n/g, '\r\n');
    for (const c of [
      { op: 'add', title: 'New', details: 'a\nb' },
      { op: 'edit', at: at(crlf, 'mine', 0), title: 'Renamed', details: 'one\ntwo', size: 'small' },
      { op: 'move', at: at(crlf, 'mine', 0), dir: 'down' },
      { op: 'remove', at: at(crlf, 'mine', 0) },
      { op: 'keep', at: at(crlf, 'suggested', 1) },
      { op: 'drop', at: at(crlf, 'suggested', 0) },
    ] as IdeaChange[]) {
      const t = change(crlf, c);
      expect(t.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    }
    // One CRLF line in an LF file keeps its own ending; the new lines are LF.
    const mixed = SAMPLE.replace('Shipped 2026-10-01.\n', 'Shipped 2026-10-01.\r\n');
    expect(change(mixed, { op: 'add', title: 'New' })).toBe(change(SAMPLE, { op: 'add', title: 'New' }).replace('Shipped 2026-10-01.\n', 'Shipped 2026-10-01.\r\n'));
    const open = '\uFEFF## A\na';
    expect(change(open, { op: 'add', title: 'B' })).toBe('\uFEFF## A\na\n\n## B\n_Added 2026-10-13 by the owner_');
    // The idea that ended the file without a newline moves up: it gets one, and the file still ends without.
    const two = '## A\na\n\n## B\nb';
    expect(change(two, { op: 'move', at: at(two, 'mine', 1), dir: 'up' })).toBe('## B\nb\n\n## A\na');
    expect(change(two, { op: 'remove', at: at(two, 'mine', 1) })).toBe('## A\na');
  });

  // The review of r3: in a file with old Mac line endings (a bare CR), a change could put a line ending in CR right
  // before a blank line ending in LF; written together they read as one CR LF ending, and the blank line was gone.
  it('a line ending in a bare CR (an old Mac file) keeps the blank line a change puts after it', () => {
    const mixed = '## A\na\n\n## B\nb\r## C\nc\n';
    expect(change(mixed, { op: 'move', at: at(mixed, 'mine', 0), dir: 'down' })).toBe('## B\nb\n\n## A\na\n## C\nc\n');
    const mac = '## A\ra\r';
    expect(change(mac, { op: 'add', title: 'B' })).toBe('## A\ra\n\n## B\n_Added 2026-10-13 by the owner_\n');
  });

  it('keeps unknown lines and sections exactly through every kind of change', () => {
    const odd = lines(
      'Some notes the owner typed at the top.',
      '',
      '# Future ideas',
      'Intro line under his heading.',
      '',
      '## One',
      '_Added 2026-10-10 by the owner_',
      '',
      '## Two',
      '',
      '# Parked for good',
      '',
      '## Something hidden',
      'With details   ',
      '\t- and a tab',
      '',
      "# Claude's suggestions",
      '',
      '## S1',
      '_Suggested 2026-10-11 by Claude_',
      '',
      '## S2',
      '<!-- trailing comment -->',
    );
    const keep = ['Some notes the owner typed at the top.\n\n# Future ideas\nIntro line under his heading.\n', '# Parked for good\n\n## Something hidden\nWith details   \n\t- and a tab\n', '<!-- trailing comment -->'];
    for (const c of [
      { op: 'add', title: 'Three' },
      { op: 'edit', at: at(odd, 'mine', 1), title: 'Two!', details: 'now with details' },
      { op: 'move', at: at(odd, 'mine', 1), dir: 'up' },
      { op: 'remove', at: at(odd, 'mine', 0) },
      { op: 'keep', at: at(odd, 'suggested', 0) },
      { op: 'drop', at: at(odd, 'suggested', 0) },
    ] as IdeaChange[]) {
      const t = change(odd, c);
      for (const k of keep) expect(t, c.op).toContain(k);
      expect(readIdeas(t).other).toEqual(['Parked for good']);
    }
  });
});

// Hand edits the first version read wrongly (a review): an unclosed block hid the rest of the file, any
// section with "ideas" in its title was his list, a bullet list didn't show at all, and some lines took seconds to read.
describe('files edited by hand', () => {
  it('a code block or comment that is never closed hides nothing, so Remove takes only its own idea; "```npm test``` fails" is inline code', () => {
    const t = lines('# Future ideas', '## A', '```npm test``` fails on the box', '## B', 'b', "# Claude's suggestions", '## S1', '# Done', '## D');
    expect(readIdeas(t)).toMatchObject({ mine: [{ title: 'A', details: '```npm test``` fails on the box' }, { title: 'B' }], suggested: [{ title: 'S1' }], other: ['Done'] });
    expect(change(t, { op: 'remove', at: at(t, 'mine', 0) })).toBe(t.replace('## A\n```npm test``` fails on the box\n', ''));
    // Opened by hand and never closed: that line is text, and the ideas after it, and one added after them, show.
    for (const open of ['```sh', '~~~', '<!-- Claude: decide after #66']) {
      const u = t.replace('```npm test``` fails on the box', open);
      expect(titles(u), open).toEqual(['A', 'B']);
      expect(titles(u, 'suggested'), open).toEqual(['S1']);
      expect(readIdeas(u).mine[0].details, open).toBe(open);
      expect(titles(change(u, { op: 'add', title: 'New idea' })), open).toEqual(['A', 'B', 'New idea']);
      expect(change(u, { op: 'remove', at: at(u, 'mine', 0) }), open).toBe(u.replace(`## A\n${open}\n`, ''));
    }
    // A block closed further down still holds what is in it, as Markdown reads it; so does a comment.
    expect(titles(lines('## A', '````', '## in the block', '```', '````', '## B'))).toEqual(['A', 'B']);
    expect(titles(lines('## A', '<!--', '## in the comment', '-->', '## B'))).toEqual(['A', 'B']);
    // Inline code opens no block, so it can't be closed by a fence further down (B's own) and hide B, which would leave
    // B's closing fence a block opened by hand (the review of r2: no test held this rule, now in fenceOf).
    const inline = '# Future ideas\n## A\n```npm test``` fails on the box\n\n## B\n```\nnpm test\n```\n\n## C\nc\n';
    expect(readIdeas(inline)).toMatchObject({ mine: [{ title: 'A' }, { title: 'B' }, { title: 'C' }], stray: null });
    expect(readIdeas('## A\n```npm test``` fails').stray).toBeNull();
  });

  // The review of r2: two valid Markdown forms made the reader hide the ideas after them, and a Remove of the first idea
  // deleted them with it.
  it('a code block first in a list item ("- ```js", GFM) and a comment written "<!-->" or "<!--->" (whole in CommonMark) hide nothing, so Remove takes only its own idea', () => {
    // The item's closing fence is indented: read as an opening one, it held B and C up to C's own fence.
    const item = '# Future ideas\n\n## A\n- ```js\n  const x = 1;\n  ```\n\n## B\nb\n\n## C\n```\nnpm test\n```\n';
    expect(readIdeas(item)).toMatchObject({ mine: [{ title: 'A', details: '- ```js\n  const x = 1;\n  ```' }, { title: 'B' }, { title: 'C' }], stray: null });
    expect(change(item, { op: 'remove', at: at(item, 'mine', 0) })).toBe('# Future ideas\n\n## B\nb\n\n## C\n```\nnpm test\n```\n');
    // "-->" was looked for only after the 4 characters of "<!--": the arrow in B ended a comment that hid B.
    const arrow = '## A\n<!-->\n\n## B\nSettings --> Display\n\n## C';
    expect(titles(arrow)).toEqual(['A', 'B', 'C']);
    expect(readIdeas(arrow).stray).toBeNull();
    expect(change(arrow, { op: 'remove', at: at(arrow, 'mine', 0) })).toBe('## B\nSettings --> Display\n\n## C');
    // The other forms: a numbered item, tildes, a "## " line inside the item's block (text), "<!--->".
    expect(titles(lines('## A', '1. ```sh', '   ## in the block', '   ```', '## B', '* ~~~', '  x', '  ~~~', '## C', '<!--->', '## D', '-->', '## E'))).toEqual(['A', 'B', 'C', 'D', 'E']);
    // An item's block not closed in it ends with the item, at the first line indented less than the item's text (as
    // CommonMark has it): nothing is left open, so a code block further down can't close it over B and C.
    const unclosed = lines('## A', '- ```js', '  const x = 1;', '', '## B', 'b', '', '## C', '```', 'npm test', '```');
    expect(readIdeas(unclosed)).toMatchObject({ mine: [{ title: 'A', details: '- ```js\n  const x = 1;' }, { title: 'B' }, { title: 'C' }], stray: null });
    expect(titles(lines('## A', '- ```js', '  ## in the item\'s block', '## B'))).toEqual(['A', 'B']);
    // Added details with an item's block left open: it is closed in the item, so they read back as written.
    const added = change(item, { op: 'add', title: 'D', details: '- ```sh\n  npm test' });
    expect(titles(added)).toEqual(['A', 'B', 'C', 'D']);
    expect(added).toContain('## D\n_Added 2026-10-13 by the owner_\n\n- ```sh\n  npm test\n  ```\n');
    // Blank lines don't end the item's block ("  b" after one is still in it), so its own fence closes it, and the code
    // block further down is C's own (the review of r3: no test held this).
    const blanks = lines('## A', '- ```js', '  a', '', '  b', '  ```', '', '## B', 'b', '', '## C', '```', 'npm test', '```');
    expect(readIdeas(blanks)).toMatchObject({ mine: [{ title: 'A' }, { title: 'B' }, { title: 'C', details: '```\nnpm test\n```' }], stray: null });
    // The closing fence's indentation is counted from the item's text, which "10. ```" and "-<tab>```" start 4 columns
    // in: details with such blocks closed are written as they are, with no second closing fence.
    const deep = change(item, { op: 'add', title: 'E', details: '10. ```sh\n    npm test\n    ```\n-\t~~~\n\tx\n\t~~~' });
    expect(deep).toContain('## E\n_Added 2026-10-13 by the owner_\n\n10. ```sh\n    npm test\n    ```\n-\t~~~\n\tx\n\t~~~\n');
    expect(readIdeas(deep).mine[3].details).toBe('10. ```sh\n    npm test\n    ```\n-\t~~~\n\tx\n\t~~~');
  });

  it("only the first section that reads as his list and the first that reads as Claude's are lists; records and later look-alikes are kept, and nothing is filed under them", () => {
    const t = lines(
      '# Future ideas', '## A', "# Claude's suggestions", '## S1', '# Rejected ideas', '## R1', 'we said no',
      '# Dropped suggestions (do not suggest again)', '## Old S', '# Ideas Claude already built', '## Built one', '# More ideas', '## M1',
    );
    expect(readIdeas(t)).toMatchObject({
      mine: [{ title: 'A' }], suggested: [{ title: 'S1' }],
      other: ['Rejected ideas', 'Dropped suggestions (do not suggest again)', 'Ideas Claude already built', 'More ideas'],
    });
    expect(change(t, { op: 'add', title: 'New one' })).toBe(t.replace('## A\n', '## A\n\n## New one\n_Added 2026-10-13 by the owner_\n\n'));
    const kept = change(t, { op: 'keep', at: at(t, 'suggested', 0) });
    expect(titles(kept)).toEqual(['A', 'S1']);
    expect(kept).toContain('# Rejected ideas\n## R1\nwe said no\n# Dropped');
    // A record before his list doesn't take its place; with no list at all, his is started before the first section.
    const first = lines('# Done ideas', '## D1', '', '# Future ideas', '## A');
    expect(readIdeas(first)).toMatchObject({ mine: [{ title: 'A' }], other: ['Done ideas'] });
    expect(change(lines('# Rejected ideas', '## R1'), { op: 'add', title: 'Mine' })).toBe(lines('# Future ideas', '', '## Mine', '_Added 2026-10-13 by the owner_', '', '# Rejected ideas', '## R1'));
  });

  // The final review: sorting by words still misread plausible titles. A title naming Claude made his list Claude's
  // (and the real "# Claude's suggestions" a section not shown); a negated record word ("not built") hid his whole list,
  // and Add started a second "# Future ideas" at the top.
  it("the headings the window writes are the two lists, whatever else a title says; words decide only for a list whose own heading is missing; a negated record word isn't a record", () => {
    for (const mine of ['# My ideas (Claude: add yours below)', '# Ideas for Claude to build']) {
      const t = lines(mine, '## A', "# Claude's suggestions", '## S1');
      expect(readIdeas(t), mine).toMatchObject({ mine: [{ title: 'A' }], suggested: [{ title: 'S1' }], other: [] });
      // With no "# Claude's suggestions" at all, it is still his list.
      expect(readIdeas(lines(mine, '## A')), mine).toMatchObject({ mine: [{ title: 'A' }], suggested: [], other: [] });
    }
    for (const heading of ['# Future ideas (not built yet)', '# Ideas not done yet', '# Future ideas: what is not finished', '# Ideas not yet built', "# Ideas that aren't finished"]) {
      const t = lines('<!-- how this file works -->', '', heading, '', '## A', '', "# Claude's suggestions", '', '## S1');
      expect(readIdeas(t), heading).toMatchObject({ mine: [{ title: 'A' }], suggested: [{ title: 'S1' }], other: [] });
      // Add goes under it: no second "# Future ideas".
      expect(change(t, { op: 'add', title: 'New' }), heading).toBe(t.replace('## A\n', '## A\n\n## New\n_Added 2026-10-13 by the owner_\n'));
    }
    // Case, punctuation and a trailing part don't matter for the window's own headings; the first of each is the list.
    expect(readIdeas(lines('# More ideas', '## M', '# FUTURE IDEAS!', '## F', '# Claude’s Suggestions: newest first', '## S', '# Suggestions', '## X'))).toMatchObject({
      mine: [{ title: 'F' }], suggested: [{ title: 'S' }], other: ['More ideas', 'Suggestions'],
    });
    // Records are never lists, found by their own heading or not.
    const records = ['# Rejected ideas', '# Dropped suggestions (do not suggest again)', '# Ideas Claude already built', '# Done ideas', "# Suggestions we won't do"];
    const r = readIdeas(lines(...records.flatMap((h, i) => [h, `## R${i}`])));
    expect(r).toMatchObject({ mine: [], suggested: [], other: records.map((h) => h.slice(2)) });
    expect(change(lines(...records), { op: 'add', title: 'Mine' }).startsWith('# Future ideas\n\n## Mine\n')).toBe(true);
  });

  // The review of r2: a record headed like a list ("# Future ideas: done") above the real heading won over it, so the
  // record was his list (Add filed new ideas under it) and the real one hidden; above "# Claude's suggestions", a
  // "(dropped)" section was the live suggestions, and Keep moved a dropped idea into his list.
  it('a record headed like a list ("# Future ideas: done", "# Claude\'s suggestions (dropped)") stays a record above the real heading, which is the list', () => {
    for (const done of ['# Future ideas: done', '# Future ideas (built)']) {
      const t = lines('<!-- how this file works -->', '', done, '', '## Old', '', '# Future ideas', '', '## A', '', "# Claude's suggestions", '', '## S1');
      expect(readIdeas(t), done).toMatchObject({ mine: [{ title: 'A' }], suggested: [{ title: 'S1' }], other: [done.slice(2)] });
      expect(change(t, { op: 'add', title: 'New' }), done).toBe(t.replace('## A\n', '## A\n\n## New\n_Added 2026-10-13 by the owner_\n'));
    }
    for (const dropped of ["# Claude's suggestions (dropped)", "# Claude's suggestions: rejected"]) {
      const t = lines('# Future ideas', '', '## A', '', dropped, '', '## Old S', '', "# Claude's suggestions", '', '## S1');
      expect(readIdeas(t), dropped).toMatchObject({ mine: [{ title: 'A' }], suggested: [{ title: 'S1' }], other: [dropped.slice(2)] });
      const kept = change(t, { op: 'keep', at: at(t, 'suggested', 0) });
      expect([titles(kept), titles(kept, 'suggested')], dropped).toEqual([['A', 'S1'], []]);
      expect(kept, dropped).toContain(`${dropped}\n\n## Old S\n`);
    }
    // Written just as the window writes it, the heading is the list wherever it is; a trailing part that names no record
    // (or a negated one) doesn't matter, and when every such heading names a record, the first is the list after all.
    expect(readIdeas(lines('# Future ideas (not built yet)', '## A', '# Future ideas', '## B'))).toMatchObject({ mine: [{ title: 'B' }], other: ['Future ideas (not built yet)'] });
    expect(readIdeas(lines('# Future ideas: done', '## D', '# Future ideas (not built yet)', '## A'))).toMatchObject({ mine: [{ title: 'A' }], other: ['Future ideas: done'] });
    expect(readIdeas(lines('# Future ideas: done', '## D', '# Future ideas (built)', '## B'))).toMatchObject({ mine: [{ title: 'D' }], other: ['Future ideas (built)'] });
  });

  it("with no list heading of its own, Claude's list is found by the words after a ':' too; his by name stays his", () => {
    for (const s of ["# Ideas: Claude's suggestions", '# Claude: suggestions']) {
      expect(readIdeas(lines('# Future ideas', '## A', s, '## S1')), s).toMatchObject({ mine: [{ title: 'A' }], suggested: [{ title: 'S1' }], other: [] });
      expect(readIdeas(lines(s, '## S1')), s).toMatchObject({ mine: [], suggested: [{ title: 'S1' }], other: [] });
    }
    for (const mine of ["# My ideas (Claude's go below)", "# the owner's ideas: suggestions welcome"]) {
      expect(readIdeas(lines(mine, '## A')), mine).toMatchObject({ mine: [{ title: 'A' }], suggested: [], other: [] });
    }
  });

  // The review of r3: "suggest…" anywhere in a title made it Claude's list, so his list headed "# Ideas (suggestions
  // welcome)" showed as Claude's suggestions, with Keep and Drop; next to "# Claude's suggestions" it was a section the
  // window doesn't show, and Add started a second "# Future ideas" at the top.
  it("his list headed with \"suggest…\" or \"Claude's\" after its main part stays his: those words name Claude's list only with Claude named, and only in a file with no heading for Claude's list", () => {
    for (const mine of ['# Ideas (suggestions welcome)', '# Wishlist: suggested features', "# Ideas (Claude's go below)", '# Ideas for Claude to build (suggestions welcome)']) {
      expect(readIdeas(lines(mine, '', '## A')), mine).toMatchObject({ mine: [{ title: 'A' }], suggested: [], other: [] });
    }
    // Next to Claude's own heading, even words that do name Claude's list don't take his away.
    for (const mine of ['# Ideas (suggestions welcome)', '# Wishlist: suggested features', "# Ideas (Claude's go below)", '# Ideas (Claude: add your suggestions below)']) {
      const t = lines(mine, '', '## A', '', "# Claude's suggestions", '', '## S1');
      expect(readIdeas(t), mine).toMatchObject({ mine: [{ title: 'A' }], suggested: [{ title: 'S1' }], other: [] });
      expect(change(t, { op: 'add', title: 'New' }), mine).toBe(t.replace('## A\n', '## A\n\n## New\n_Added 2026-10-13 by the owner_\n'));
      // A record of Claude's list is such a heading too.
      expect(titles(lines("# Claude's suggestions (dropped)", '', '## X', '', mine, '', '## A')), mine).toEqual(['A']);
    }
  });

  // The last review of r3-fix: words that only speak to Claude ("Claude: add your suggestions below") took his list away
  // next to a list of Claude's found by its words ("# Claude's ideas"); and a list of Claude's named by the words after
  // its main part ("# Ideas: Claude's suggestions") was read as his next to a record of Claude's list.
  it("words that only speak to Claude never take his list away, and words that name Claude's list make it Claude's", () => {
    for (const claudes of ["# Claude's ideas", '# Suggestions', '# Suggested by Claude', '# Claude suggestions', '# Ideas from Claude']) {
      const t = lines('# Ideas (Claude: add your suggestions below)', '', '## A', '_Added 2026-10-13 by the owner_', '', claudes, '', '## S1');
      expect(readIdeas(t), claudes).toMatchObject({ mine: [{ title: 'A' }], suggested: [{ title: 'S1' }], other: [] });
      expect(change(t, { op: 'add', title: 'New' }), claudes).toBe(t.replace('_Added 2026-10-13 by the owner_\n', '_Added 2026-10-13 by the owner_\n\n## New\n_Added 2026-10-13 by the owner_\n'));
    }
    const t = lines('# Future ideas', '', '## A', '', "# Claude's suggestions (dropped)", '', '## Old S', '', "# Ideas: Claude's suggestions", '', '## S1');
    expect(readIdeas(t)).toMatchObject({ mine: [{ title: 'A' }], suggested: [{ title: 'S1' }], other: ["Claude's suggestions (dropped)"] });
    const kept = change(t, { op: 'keep', at: at(t, 'suggested', 0) });
    expect([titles(kept), titles(kept, 'suggested'), readIdeas(kept).other]).toEqual([['A', 'S1'], [], ["Claude's suggestions (dropped)"]]);
  });

  // The review of r3: when every heading named for a list named a record, the first of them was the list, even with
  // another heading that named the real one by its words.
  it('a record headed like a list is that list only when no other heading reads as it', () => {
    const done = lines('# Future ideas: done', '## D', '# My ideas', '## A', "# Claude's suggestions", '## S');
    expect(readIdeas(done)).toMatchObject({ mine: [{ title: 'A' }], suggested: [{ title: 'S' }], other: ['Future ideas: done'] });
    expect(change(done, { op: 'add', title: 'New' })).toBe(done.replace('## A\n', '## A\n\n## New\n_Added 2026-10-13 by the owner_\n\n'));
    const dropped = lines('# Future ideas', '## A', "# Claude's suggestions (dropped)", '## X', '# Claude: suggestions', '## S');
    expect(readIdeas(dropped)).toMatchObject({ mine: [{ title: 'A' }], suggested: [{ title: 'S' }], other: ["Claude's suggestions (dropped)"] });
    const kept = change(dropped, { op: 'keep', at: at(dropped, 'suggested', 0) });
    expect([titles(kept), titles(kept, 'suggested'), readIdeas(kept).other]).toEqual([['A', 'S'], [], ["Claude's suggestions (dropped)"]]);
    expect(kept).toContain("# Claude's suggestions (dropped)\n## X\n");
    // With no other, the record is the list (as with two records above).
    expect(readIdeas(lines('# Future ideas: done', '## D', "# Claude's suggestions (dropped)", '## X', '# Rejected ideas', '## R'))).toMatchObject({
      mine: [{ title: 'D' }], suggested: [{ title: 'X' }], other: ['Rejected ideas'],
    });
  });

  it('text in a list that belongs to no idea (a bullet list typed by hand) is counted, so the window can say so; comments, code, records and details are not', () => {
    const bullets = lines('# Future ideas', '', '- Drag a window to the other monitor (asked twice)', '- Keyboard shortcut for Add window', '', "# Claude's suggestions", '1. Plan meter on the tab');
    expect(readIdeas(bullets)).toEqual({ mine: [], suggested: [], other: [], loose: { lines: 3, group: 'mine', first: '- Drag a window to the other monitor (asked twice)' }, stray: null });
    expect(readIdeas(lines("# Claude's suggestions", 'Plan meter', '==========', '## S1')).loose).toEqual({ lines: 2, group: 'suggested', first: 'Plan meter' });
    const long = `Notes at the top: ${'y'.repeat(300)}`;
    expect(readIdeas(lines(long, '## A')).loose).toEqual({ lines: 1, group: 'mine', first: long.slice(0, 160) });
    for (const t of [change(null, { op: 'add', title: 'A', details: '- a bullet in its details' }), lines('```', 'code', '```', '# Done', '- shipped', '# Future ideas', '## A', '- detail')]) {
      expect(readIdeas(t).loose).toBeNull();
    }
  });

  it('the note is the line right under the heading, or one set in _ or * after blank lines; details typed with "Size: …" first stay details', () => {
    const t = lines('## Under', 'Added 2026-10-13 by the owner · small', '', '## Spaced', '', '_Suggested 2026-10-12 by Claude · a day_', '', 'Its details.', '## Plain after a blank', '', 'Size: depends on #66.', 'More text.');
    expect(readIdeas(t).mine.map((i) => [i.note, i.size, i.details])).toEqual([
      ['Added 2026-10-13 by the owner · small', 'small', ''],
      ['Suggested 2026-10-12 by Claude · a day', 'a day', 'Its details.'],
      ['', null, 'Size: depends on #66.\nMore text.'],
    ]);
    // His edit of an idea without a note: new details that start "Size: …" stay details; a size set later gets a note of its own.
    const bare = lines('## No note', 'old text');
    const e = change(bare, { op: 'edit', at: at(bare, 'mine', 0), title: 'No note', details: 'Size: depends on #66, which is not built yet.\nMore text.', size: '' });
    expect(e).toBe(lines('## No note', '', 'Size: depends on #66, which is not built yet.', 'More text.'));
    expect(readIdeas(e).mine[0]).toMatchObject({ note: '', size: null, details: 'Size: depends on #66, which is not built yet.\nMore text.' });
    const sized = change(e, { op: 'edit', at: at(e, 'mine', 0), title: 'No note', details: readIdeas(e).mine[0].details, size: 'a day' });
    expect(readIdeas(sized).mine[0]).toMatchObject({ note: 'Size: a day', size: 'a day', details: 'Size: depends on #66, which is not built yet.\nMore text.' });
    // A size cleared from a note that said only "Size: …": details kept as written go after a blank line, so their
    // first line isn't read as the note in its place (the read-back check refused this before; the old code misread it).
    const claude = lines('## Hand written', 'Size: small', 'Size: depends on #66.', 'More text.');
    const cleared = change(claude, { op: 'edit', at: at(claude, 'mine', 0), title: 'Hand written', details: readIdeas(claude).mine[0].details, size: '' });
    expect(cleared).toBe(lines('## Hand written', '', 'Size: depends on #66.', 'More text.'));
    expect(readIdeas(cleared).mine[0]).toMatchObject({ note: '', size: null, details: 'Size: depends on #66.\nMore text.' });
  });

  it('an edit checks the limits only of what it changes, so a long hand-written idea can still get a size', () => {
    const long = lines(`## ${'T'.repeat(250)}`, 'x'.repeat(25_000));
    const cur = readIdeas(long).mine[0];
    const e = change(long, { op: 'edit', at: at(long, 'mine', 0), title: cur.title, details: cur.details, size: 'a day' });
    expect(readIdeas(e).mine[0]).toMatchObject({ title: cur.title, size: 'a day', details: cur.details });
    expect(() => change(long, { op: 'edit', at: at(long, 'mine', 0), title: cur.title, details: `${cur.details}y`, size: '' })).toThrow('The details can be at most 20000 characters.');
    expect(() => change(long, { op: 'edit', at: at(long, 'mine', 0), title: 'T'.repeat(201), details: cur.details, size: '' })).toThrow('A title can be at most 200 characters.');
  });

  // The review of r2: Edit, Move and Keep spread an idea's lines into the arguments of a call (splice, push), and an
  // idea of more than about 122,000 lines threw RangeError ("Maximum call stack size exceeded").
  it('an idea of 200,000 lines can be edited, moved and kept', () => {
    const body = 'x\n'.repeat(200_000).trimEnd();
    const t = lines('# Future ideas', '## A', body, '## B', 'b');
    const a = readIdeas(t).mine[0]; // read once: each read of these files takes about 0.1 s
    const aim: IdeaAt = { group: 'mine', index: 0, key: a.key };
    expect(readIdeas(change(t, { op: 'edit', at: aim, title: 'A', details: a.details, size: 'a day' })).mine[0]).toMatchObject({ title: 'A', size: 'a day', details: a.details });
    expect(change(t, { op: 'move', at: aim, dir: 'down' })).toBe(lines('# Future ideas', '## B', 'b', '## A', body));
    const s = lines('# Future ideas', '## A', "# Claude's suggestions", '## S1', body);
    const s1 = readIdeas(s).suggested[0];
    expect(readIdeas(change(s, { op: 'keep', at: { group: 'suggested', index: 0, key: s1.key } }))).toMatchObject({
      mine: [{ title: 'A' }, { title: 'S1', kept: '2026-10-13', details: s1.details }], suggested: [],
    });
  });

  it('long lines and many sections are read in time in step with their size (the server reads the file synchronously)', () => {
    const spaces = ' '.repeat(100_000);
    // Both limits below are checked as the best of up to 5 runs (helpers/timing.ts): a busy box (load 20 to 50) stalls one run,
    // while the quadratic reads these guard against took seconds to minutes on every run.
    const reads = () => { for (const t of [
      `## a${spaces}b`, // a heading
      `## A\n_Added 2026-10-13 by the owner${spaces}x_`, // a note, and what is around it
      `## A\nAdded 2026-10-13 by${spaces}x`,
      `## A\n_Added 2026-10-13${spaces}·${spaces}·${spaces}x_`,
      `## A\n${spaces}x\n${'\n'.repeat(1000)}`, // details
      '# S\n## I\n'.repeat(40_000), // many sections, each with an idea
    ]) readIdeas(t); expect(() => change('', { op: 'add', title: 'x', details: `a${spaces}${spaces}b` })).toThrow(BadChange); }; // refused at once
    expectFast('long lines in ideas', reads, 10_000); // each of these took seconds to minutes before
    // The final review's inputs (16 s, 2.6 s and 1 s before), a note with many "·" (its parts were found by adding to a
    // string and looking at its end), and a heading after a long run of spaces: each one well under 100 ms on a quiet box,
    // and under 1 s in the best of 5 runs here.
    const space = (n: number) => ' '.repeat(n);
    for (const [name, read] of [
      ['a backtick fence with a backtick far along its line', () => readIdeas(`## A\n${'`'.repeat(200_000)}x\``)],
      ['a heading of spaces up to a U+2028', () => readIdeas(`##${space(40_000)}\u2028`)],
      ['a size note of spaces up to a U+2028', () => readNote(`Size:${space(40_000)}\u2028`)],
      ['the same in a file', () => readIdeas(`## A\n_Size:${space(40_000)}\u2028x_`)],
      ['a heading with a U+2028 after spaces', () => readIdeas(`## A\n##${space(40_000)}B\u2028C`)],
      ['a note of 100,000 "·"', () => readIdeas(`## A\n_Added 2026-10-13 by the owner ${'·'.repeat(100_000)}_`)],
      ['a note of 50,000 parts', () => readIdeas(`## A\n_Added 2026-10-13 by the owner${' · x'.repeat(50_000)}_`)],
      ['a long section title with record words', () => readIdeas(`# ${'not done '.repeat(20_000)}\n## A`)],
      ['a list item of spaces before a fence that never comes', () => readIdeas(`## A\n-${space(100_000)}x`)],
    ] as Array<[string, () => unknown]>) {
      expectFast(name, read, 1000);
    }
  });

  it('a "## " heading with a U+2028 or U+2029 in its title is a heading (it was read as a line of the idea above it, so a Remove of that one took it along)', () => {
    const t = lines('# Future ideas', '## A', 'a', '## B\u2028C', 'c', '## D\u2029', 'd');
    expect(titles(t)).toEqual(['A', 'B\u2028C', 'D']);
    expect(readIdeas(t).mine[0].details).toBe('a');
    expect(change(t, { op: 'remove', at: at(t, 'mine', 0) })).toBe(lines('# Future ideas', '## B\u2028C', 'c', '## D\u2029', 'd'));
    // Details that would read as such a heading are kept from it, as any other.
    const added = change(t, { op: 'add', title: 'E', details: '## F\u2028G' });
    expect(titles(added)).toEqual(['A', 'B\u2028C', 'D', 'E']);
    expect(readIdeas(added).mine[3].details).toBe('## F\u2028G');
  });
});

// The final review: a block opened by hand and never closed hid nothing on its own, but a change that
// wrote a closing line after it turned it back on: other ideas vanished from the window while the change answered 200,
// sometimes the one just added or edited, and a Remove of the idea that then held them deleted them from the file.
// Every change is now read back before it is written, and refused unless it reads as intended.
describe('a block opened by hand and never closed', () => {
  const CODE = lines('# Future ideas', '', '## A', '```sh', 'npm test', '', '## B', 'b', '', "# Claude's suggestions", '', '## S1', '_Suggested 2026-10-13 by Claude_');
  const COMMENT = lines('# Future ideas', '', '## A', '<!-- Claude: decide after #66', '', '## B', 'b', '', '## C', 'c', '', "# Claude's suggestions", '', '## S1');
  const codeMsg = 'That change would hide other ideas, so nothing was changed: a code block (```) in the file was opened by hand and never closed, at line 4, in the idea "A" ("```sh"). Close it in the file (or ask Claude to), then try again.';
  const commentMsg = 'That change would hide other ideas, so nothing was changed: a comment (<!--) in the file was opened by hand and never closed, at line 4, in the idea "A" ("<!-- Claude: decide after #66"). Close it in the file (or ask Claude to), then try again.';
  const refused = (text: string, c: IdeaChange) => { try { change(text, c); } catch (e) { return e instanceof BadChange ? e.message : `not BadChange: ${String(e)}`; } return 'went through'; };

  it('is read as text and reported: the idea it is in, its line, what it opens, how many there are', () => {
    expect(titles(CODE)).toEqual(['A', 'B']);
    expect(readIdeas(CODE).stray).toEqual({ line: 4, idea: 'A', kind: 'code', text: '```sh', count: 1 });
    expect(readIdeas(COMMENT).stray).toEqual({ line: 4, idea: 'A', kind: 'comment', text: '<!-- Claude: decide after #66', count: 1 });
    expect(readIdeas(lines('~~~', '## A', '<!--')).stray).toEqual({ line: 1, idea: null, kind: 'code', text: '~~~', count: 2 });
    expect(readIdeas(SAMPLE).stray).toBeNull();
    expect(readIdeas(lines('## A', '```', 'closed', '```', '<!-- closed -->', '<!--', 'closed too', '-->')).stray).toBeNull();
  });

  it('(a) Add with details holding a code block, after an unclosed "```sh": refused, the file as it was; (e) then Remove of that idea takes only it', () => {
    expect(refused(CODE, { op: 'add', title: 'New', details: 'Command:\n```\nnpm test\n```' })).toBe(codeMsg);
    // What would have been written read as [A]: B and New inside A's code block, and Remove A deleted them.
    expect(change(CODE, { op: 'remove', at: at(CODE, 'mine', 0) })).toBe(lines('# Future ideas', '', '## B', 'b', '', "# Claude's suggestions", '', '## S1', '_Suggested 2026-10-13 by Claude_'));
    // A change that writes no closing line after it goes through, the block still read as text.
    const plain = change(CODE, { op: 'add', title: 'New', details: 'Plain details.', size: 'a day' });
    expect(titles(plain)).toEqual(['A', 'B', 'New']);
    expect(readIdeas(plain).stray).toEqual(readIdeas(CODE).stray);
  });

  it('(b) Add with an arrow ("-->") after an unclosed "<!--", in its details, title or size: refused; (c) so is an Edit to such details', () => {
    expect(titles(COMMENT)).toEqual(['A', 'B', 'C']);
    expect(refused(COMMENT, { op: 'add', title: 'New', details: 'Settings --> Display --> Scale' })).toBe(commentMsg);
    expect(refused(COMMENT, { op: 'add', title: 'Settings --> Display' })).toBe(commentMsg);
    expect(refused(COMMENT, { op: 'add', title: 'New', size: '1 --> 2 hours' })).toBe(commentMsg);
    expect(refused(COMMENT, { op: 'edit', at: at(COMMENT, 'mine', 1), title: 'B', details: 'Open File --> Save' })).toBe(commentMsg);
    // Before A, an arrow closes nothing: the edit of an idea above the comment goes through.
    const above = lines('# Future ideas', '## Z', 'z', ...COMMENT.split('\n').slice(1));
    expect(titles(change(above, { op: 'edit', at: at(above, 'mine', 0), title: 'Z', details: 'Open File --> Save' }))).toEqual(['Z', 'A', 'B', 'C']);
  });

  it('(d) Move that puts an unclosed "<!--" above an arrow: refused either way round; a move that closes nothing goes through', () => {
    const t = lines('# Future ideas', '', '## A', 'Settings --> Display', '', '## B', '<!-- stray', '', '## C', 'c');
    expect(titles(t)).toEqual(['A', 'B', 'C']);
    const msg = 'That change would hide other ideas, so nothing was changed: a comment (<!--) in the file was opened by hand and never closed, at line 7, in the idea "B" ("<!-- stray"). Close it in the file (or ask Claude to), then try again.';
    expect(refused(t, { op: 'move', at: at(t, 'mine', 1), dir: 'up' })).toBe(msg);
    expect(refused(t, { op: 'move', at: at(t, 'mine', 0), dir: 'down' })).toBe(msg);
    expect(titles(change(t, { op: 'move', at: at(t, 'mine', 2), dir: 'up' }))).toEqual(['A', 'C', 'B']);
  });

  it("Keep that puts a suggestion's code block after an unclosed fence in his list: refused, naming the block that would hide them; Drop goes through", () => {
    const t = lines("# Claude's suggestions", '', '## S1', '_Suggested 2026-10-13 by Claude_', '', '```', 'x', '```', '', '# Future ideas', '', '## A', '~~~', '```sh', '', '## B', 'b');
    expect([titles(t), titles(t, 'suggested')]).toEqual([['A', 'B'], ['S1']]);
    expect(readIdeas(t).stray).toMatchObject({ line: 13, idea: 'A', kind: 'code', text: '~~~', count: 2 });
    // The "```sh" at line 14 is the one S1's fence would close; the "~~~" before it, the first in the file, stays text.
    expect(refused(t, { op: 'keep', at: at(t, 'suggested', 0) })).toContain('a code block (```) in the file was opened by hand and never closed, at line 14, in the idea "A" ("```sh"), and 1 more line like it. Close them in the file');
    expect(titles(change(t, { op: 'drop', at: at(t, 'suggested', 0) }), 'suggested')).toEqual([]);
  });

  it("a change that wouldn't read back as written for another reason is refused too, saying so", () => {
    // A hand-written note whose "by the owner" sits after a "·": its size is read as "by the owner", and a new size would
    // leave a line that no longer reads as a note at all.
    const t = lines('## A', 'Added later · by the owner', 'text');
    expect(readIdeas(t).mine[0]).toMatchObject({ note: 'Added later · by the owner', size: 'by the owner', details: 'text' });
    const unsafe = "That change wouldn't read back the way it should (hand edits in the file get in its way), so nothing was changed. Ask Claude to make it in the file.";
    expect(refused(t, { op: 'edit', at: at(t, 'mine', 0), title: 'A', details: 'text', size: 'a day' })).toBe(unsafe);
    // A block left open somewhere else in the file isn't blamed: only the idea the change is aimed at read wrong, and
    // nothing would be hidden (the review of r2: the refusal named the unrelated block, telling him to close it).
    for (const open of ['<!-- stray', '```sh']) {
      const u = lines('## A', 'Added later · by the owner', 'text', '', '## B', open);
      expect(readIdeas(u).stray, open).toMatchObject({ line: 6, idea: 'B' });
      expect(refused(u, { op: 'edit', at: at(u, 'mine', 0), title: 'A', details: 'text', size: 'a day' }), open).toBe(unsafe);
    }
    // A refusal that would hide ideas names the block that does it, not the first one in the file (which stays text).
    const two = lines('# Future ideas', '## A', '```sh', '## B', '<!-- left open', '## C', 'c');
    expect(readIdeas(two).stray).toMatchObject({ line: 3, idea: 'A', count: 2 });
    expect(refused(two, { op: 'edit', at: at(two, 'mine', 2), title: 'C', details: 'Open File --> Save' })).toBe(
      'That change would hide other ideas, so nothing was changed: a comment (<!--) in the file was opened by hand and never closed, at line 5, in the idea "B" ("<!-- left open"), and 1 more line like it. Close them in the file (or ask Claude to), then try again.',
    );
    // A block that is closed opens one in the new text too, but is never named: only one left open (the review of r3).
    const closed = lines('# Future ideas', '## A', '```', 'x', '```', '## B', '<!-- left open', '## C', 'c');
    expect(refused(closed, { op: 'edit', at: at(closed, 'mine', 2), title: 'C', details: 'Open File --> Save' })).toBe(
      'That change would hide other ideas, so nothing was changed: a comment (<!--) in the file was opened by hand and never closed, at line 7, in the idea "B" ("<!-- left open"). Close it in the file (or ask Claude to), then try again.',
    );
  });

  // Files built from the lines that trip a reader up, in any order, and every change on every idea of each: a change
  // either leaves every idea it isn't aimed at exactly as it was (and does what it says), or is refused. Never one that
  // goes through while an idea vanishes. Seeded, so every run makes the same files.
  it('fuzz: every change on every idea of 300 generated files keeps the other ideas exactly as they were, or is refused', () => {
    let seed = 20261013;
    const rand = () => { // mulberry32
      seed = (seed + 0x6d2b79f5) | 0;
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T,>(a: readonly T[]): T => a[Math.floor(rand() * a.length)];
    const TRICKY = ['```', '```sh', '~~~', '````', '```npm test``` fails', '<!--', '<!-- Claude: decide after #66', '-->', 'Settings --> Display',
      '<!-- closed -->', '\\## kept from a heading', '### a sub-heading', '- a bullet', 'plain text', '', '_Size: big_', 'Size: depends on #66',
      '_Added 2026-10-12 by Claude_', '##\u2028not a heading', 'C# build'];
    const SECTIONS = ['# Future ideas', "# Claude's suggestions", '# Done', '# More ideas', '# Ideas not done yet', "# Claude's suggestions (later)"];
    const NOTES = ['_Added 2026-10-13 by the owner_', '_Suggested 2026-10-13 by Claude · about 1 hour_', '*Added by Claude on 2026-10-12*', 'Size: small'];
    // Details a change writes, and how they read back (a block they leave open is closed).
    const DETAILS: Array<[string, string]> = [
      ['', ''], ['Plain details.', 'Plain details.'], ['Command:\n```\nnpm test\n```', 'Command:\n```\nnpm test\n```'],
      ['Settings --> Display --> Scale', 'Settings --> Display --> Scale'], ['<!-- left open', '<!-- left open\n-->'],
      ['```sh\n# a shell comment', '```sh\n# a shell comment\n```'], ['## looks like an idea\n# and a section', '## looks like an idea\n# and a section'],
      ['~~~\ncode', '~~~\ncode\n~~~'],
    ];
    const file = () => {
      const out: string[] = [];
      let n = 0;
      for (let c = 3 + Math.floor(rand() * 10); c > 0; c--) {
        const k = rand();
        if (k < 0.2) out.push(pick(SECTIONS), '');
        else if (k < 0.3) out.push(pick(TRICKY));
        else {
          out.push(`## Idea ${++n}${rand() < 0.1 ? ' --> later' : ''}`);
          if (rand() < 0.6) out.push(pick(NOTES));
          for (let d = Math.floor(rand() * 4); d > 0; d--) out.push(pick(TRICKY));
          out.push('');
        }
      }
      return out.join('\n') + (rand() < 0.8 ? '\n' : '');
    };
    const keys = (l: Idea[]) => l.map((i) => i.key);
    const without = <T,>(l: T[], i: number) => l.filter((_, k) => k !== i);
    let made = 0, refusals = 0, withStray = 0;
    for (let f = 0; f < 300; f++) {
      const text = file();
      const was = readIdeas(text);
      if (was.stray) withStray++;
      const changes: Array<{ c: IdeaChange; check: (now: ReturnType<typeof readIdeas>) => void }> = [];
      for (let a = 0; a < 2; a++) {
        const [details, reads] = pick(DETAILS);
        const title = rand() < 0.2 ? 'New --> idea' : `New ${a}`;
        changes.push({ c: { op: 'add', title, details, size: rand() < 0.3 ? 'a day' : '' }, check: (now) => {
          expect(keys(now.mine.slice(0, -1))).toEqual(keys(was.mine));
          expect(now.mine[now.mine.length - 1]).toMatchObject({ title, details: reads, by: 'the owner' });
          expect(keys(now.suggested)).toEqual(keys(was.suggested));
        } });
      }
      for (const g of ['mine', 'suggested'] as const) {
        const other: IdeaGroup = g === 'mine' ? 'suggested' : 'mine';
        was[g].forEach((idea, i) => {
          const aim = { group: g, index: i, key: idea.key };
          const [details, reads] = rand() < 0.3 ? [idea.details, idea.details] : pick(DETAILS);
          const title = rand() < 0.5 ? idea.title : `Renamed ${i}`;
          changes.push({ c: { op: 'edit', at: aim, title, details, size: rand() < 0.5 ? (idea.size ?? '') : pick(['about 2 hours', '']) }, check: (now) => {
            expect(keys(without(now[g], i))).toEqual(keys(without(was[g], i)));
            expect(now[g][i]).toMatchObject({ title, details: reads });
            expect(keys(now[other])).toEqual(keys(was[other]));
          } });
          if (g === 'mine') {
            changes.push({ c: { op: 'remove', at: aim }, check: (now) => {
              expect(keys(now.mine)).toEqual(without(keys(was.mine), i));
              expect(keys(now.suggested)).toEqual(keys(was.suggested));
            } });
            for (const dir of ['up', 'down'] as const) {
              const j = i + (dir === 'up' ? -1 : 1);
              if (j < 0 || j >= was.mine.length) continue;
              changes.push({ c: { op: 'move', at: aim, dir }, check: (now) => {
                const order = keys(was.mine);
                [order[i], order[j]] = [order[j], order[i]];
                expect(keys(now.mine)).toEqual(order);
                expect(keys(now.suggested)).toEqual(keys(was.suggested));
              } });
            }
          } else {
            changes.push({ c: { op: 'drop', at: aim }, check: (now) => {
              expect(keys(now.suggested)).toEqual(without(keys(was.suggested), i));
              expect(keys(now.mine)).toEqual(keys(was.mine));
            } });
            changes.push({ c: { op: 'keep', at: aim }, check: (now) => {
              expect(keys(now.mine.slice(0, -1))).toEqual(keys(was.mine));
              expect(now.mine[now.mine.length - 1]).toMatchObject({ title: idea.title, details: idea.details, by: 'Claude', kept: '2026-10-13' });
              expect(keys(now.suggested)).toEqual(without(keys(was.suggested), i));
            } });
          }
        });
      }
      for (const { c, check } of changes) {
        let after: string;
        try { after = change(text, c); } catch (e) {
          // Refused, never stale (every change is aimed at the idea as it is). In this set, only in a file with a block
          // left open by hand: the check doesn't get in the way of a plain change. (Out of 60,000 such files, a few dozen
          // changes were refused without one: a size cleared from a note that said only "Size: …", over details whose
          // first line is itself a note set in _ or *, which would have been read as the note. Refused, not misread.)
          expect(e, `${c.op} in:\n${text}`).toBeInstanceOf(BadChange);
          expect(was.stray, `${JSON.stringify(c)} refused in a file with no block left open:\n${text}`).not.toBeNull();
          refusals++;
          continue;
        }
        made++;
        const now = readIdeas(after);
        const where = `${JSON.stringify(c)} in:\n${text}\n---- gave:\n${after}`;
        try { check(now); } catch (e) { throw new Error(`${where}\n${(e as Error).message}`, { cause: e }); }
        expect(now.other, where).toEqual(was.other);
        expect(now.loose, where).toEqual(was.loose);
      }
    }
    // Both ways were tried many times: changes made (3,710 of 3,910 in this set; 3,957 of 4,184 before the review of r2
    // changed which sections are lists, and so how many ideas each file has) and changes refused.
    expect(withStray).toBeGreaterThan(50);
    expect(made).toBeGreaterThan(2000);
    expect(refusals).toBeGreaterThan(100);
  });
});
