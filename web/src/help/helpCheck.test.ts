// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { canonical, checkHelp, currentStamp, featureExemptions, formatReport, slotNames, stampOf, stampTopics, changedSinceStamp, sectionHasText, type CheckReport } from './helpCheck';
import { NOT_IN_HELP, REQUIRED_IDS, manifestPlace } from './manifest';
import { parseTopic } from './format';

// The help check (scripts/help-check.ts) on a throwaway copy of the repo's help: every required topic,
// a glossary, the window kinds, the tabs, screenshots, the code files the topics cover, and what NOT_IN_HELP names.
// Each test breaks one thing.

const REPO = path.resolve(import.meta.dirname, '../../..');
let dir = '';
const write = (rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const readRel = (rel: string) => fs.readFileSync(path.join(dir, rel), 'utf8');
const edit = (rel: string, fn: (s: string) => string) => write(rel, fn(readRel(rel)));
const topicFile = (id: string) => `web/src/help/topics/${id}.md`;
const SUMMARY_OK = (topics: number, terms: number) => `help check: ${topics} topics, ${terms} glossary terms; 0 missing topics, 0 files no topic covers, 0 coverage problems, 0 out of date: PASSED`;

const FIXTURE_TYPES = "export interface SlotProps {\n  'home.card': Record<string, never>;\n}\n";

function topicText(id: string, covers = [`src/${id}.ts`, 'src/shared.ts']): string {
  const title = `${id[0].toUpperCase()}${id.slice(1).replace(/-/g, ' ')} help`;
  return [
    '---', `id: ${id}`, `title: ${title}`, `kind: ${manifestPlace(id)?.group ?? 'feature'}`, 'covers:', ...covers.map((c) => `  - ${c}`),
    ...(id === 'home' ? ['slots: home.card'] : []), // the one slot the fixture's types.ts has
    `keywords: ${id}, thing`, 'stamp:', '---',
    `# ${title}`, `What ${id} is for.`, '', '## How to open it', 'Click it.', '', '## Walkthrough', '1. Do this.', '2. Then that.', '',
    '## What each part does', '- **Button**: does a thing.', '', '## Tips and limits', 'None.', '', '## Related', `- [Start](help:start)`, '- [Worksheet](help:glossary#worksheet)', '',
  ].join('\n');
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-helpcheck-'));
  write('web/src/win/tabs.ts', fs.readFileSync(path.join(REPO, 'web/src/win/tabs.ts'), 'utf8')); // the app's own tabs
  // What the manifest says no topic covers, so that list's entries exist here too.
  for (const p of Object.keys(NOT_IN_HELP)) write(p.endsWith('/') ? `${p}index.tsx` : p, '// not in help\n');
  // The window list (viewKinds.ts is in NOT_IN_HELP, so it is written after those placeholders).
  write('web/src/win/viewKinds.ts', "export const VIEWS = {\n  conversation: { label: 'Conversation', color: '#2563eb' },\n  files: { label: 'Files', color: '#d97706' },\n} as const;\nexport type ViewKind = keyof typeof VIEWS;\n");
  // The feature kit's types (also in NOT_IN_HELP, so written after the placeholders): one slot, which the home topic explains.
  write('web/src/features/types.ts', FIXTURE_TYPES);
  write('docs/screenshots/v2-files.png', 'not really a png');
  write('web/src/help/glossary.md', '# Glossary\nThe words.\n\n## Worksheet\nA session\'s tab of windows.\n\n## Port\nA number. See [Files](help:files).\n');
  write('src/shared.ts', 'export const shared = 1;\n');
  // tabs.ts is in a watched folder, so a topic covers it (as in the app).
  const more: Record<string, string[]> = { 'top-bar': ['web/src/win/tabs.ts'] };
  for (const id of REQUIRED_IDS) {
    write(`src/${id}.ts`, `export const x = '${id}';\n`);
    write(topicFile(id), topicText(id, [`src/${id}.ts`, 'src/shared.ts', ...(more[id] ?? [])]));
  }
  const r = stampTopics(dir, 'all');
  expect(r.problems).toEqual([]);
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const messages = (r: CheckReport) => r.errors.map((e) => `${e.file}: ${e.message}`);
const warnings = (r: CheckReport) => r.warnings.map((w) => `${w.file}: ${w.message}`);
const git = (...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { stdio: 'pipe' });

describe('coverage', () => {
  it('a complete, stamped help passes, with nothing to look at', () => {
    const r = checkHelp(dir);
    expect(messages(r)).toEqual([]);
    expect(r.missing).toEqual([]);
    expect(r.uncovered).toEqual([]);
    expect(r.stale).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.topics).toBe(REQUIRED_IDS.length);
    expect(r.terms).toBe(2);
    expect(formatReport(r)).toBe(SUMMARY_OK(REQUIRED_IDS.length, 2));
  });

  it('a missing topic fails, named with the file to write', () => {
    fs.rmSync(path.join(dir, topicFile('preview')));
    const r = checkHelp(dir);
    expect(r.missing).toEqual(['preview']);
    expect(r.ok).toBe(false);
    expect(formatReport(r)).toContain('Missing topics (1): write web/src/help/topics/<id>.md for each of these ids:\n  preview');
    expect(formatReport(r)).toMatch(/FAILED$/);
  });

  it('a new window kind needs its topic (kind: window) but no line in the manifest; VIEWS it can\'t read fails', () => {
    edit('web/src/win/viewKinds.ts', (s) => s.replace('files:', "gadget: { label: 'Gadget', color: '#000' },\n  files:"));
    let r = checkHelp(dir);
    expect(r.missing).toEqual(['gadget']);
    expect(messages(r)).toEqual([]);
    // Its topic says kind: feature, so Help would show it under Features: the check says so.
    write('src/gadget.ts', 'export const x = 1;\n');
    write(topicFile('gadget'), topicText('gadget'));
    stampTopics(dir, ['gadget']);
    r = checkHelp(dir);
    expect(r.missing).toEqual([]);
    expect(messages(r)).toEqual(['web/src/help/topics/gadget.md: "gadget" is a window kind (web/src/win/viewKinds.ts), so its topic says "kind: window" (it says feature)']);
    write(topicFile('gadget'), topicText('gadget').replace('kind: feature', 'kind: window'));
    stampTopics(dir, ['gadget']);
    r = checkHelp(dir);
    expect(messages(r)).toEqual([]);
    expect(r.warnings).toEqual([]); // a window kind's topic needs no manifest line, so no warning either
    expect(r.ok).toBe(true);
    // A window kind listed under another group is still wrong.
    edit('web/src/win/viewKinds.ts', (s) => s.replace('files:', "start: { label: 'Start', color: '#000' },\n  files:"));
    expect(messages(checkHelp(dir))).toEqual(['web/src/help/manifest.ts: the window kind "start" is listed under start: move it under window, or take it out (a window kind needs no line there)']);
    write('web/src/win/viewKinds.ts', 'export const views = {};\n');
    r = checkHelp(dir);
    expect(messages(r)).toEqual(['web/src/win/viewKinds.ts: couldn\'t read the window kinds (VIEWS) from it: update viewKinds in web/src/help/helpCheck.ts']);
  });

  it('every tab of the top menu bar needs its topic: a new tab without one fails, its topic missing fails, TABS it can\'t read fails', () => {
    edit('web/src/win/tabs.ts', (s) => s.replace("{ id: 'help', label: 'Help' },", "{ id: 'help', label: 'Help' },\n  { id: 'reports', label: 'Reports' },"));
    let r = checkHelp(dir);
    expect(messages(r)).toEqual(['web/src/help/manifest.ts: the top menu bar\'s tab "reports" (TABS in web/src/win/tabs.ts) has no topic in TAB_TOPICS: add it, with the id of the topic that explains its page']);
    expect(r.ok).toBe(false);
    write('web/src/win/tabs.ts', fs.readFileSync(path.join(REPO, 'web/src/win/tabs.ts'), 'utf8'));
    fs.rmSync(path.join(dir, topicFile('control')));
    r = checkHelp(dir);
    expect(r.missing).toEqual(['control']);
    write('web/src/win/tabs.ts', 'export const tabs = [];\n');
    expect(messages(checkHelp(dir))).toEqual(['web/src/win/tabs.ts: couldn\'t read the tabs (TABS) from it: update tabIds in web/src/help/helpCheck.ts']);
  });

  it('bad front matter fails with what is wrong, file by file', () => {
    edit(topicFile('files'), (s) => s.replace('kind: window', 'kind: windowz'));
    edit(topicFile('todo'), (s) => s.replace('id: todo', 'id: to-do'));
    edit(topicFile('notepad'), (s) => s.replace('keywords:', 'keyword:'));
    const r = checkHelp(dir);
    expect(messages(r)).toEqual([
      'web/src/help/topics/files.md: kind "windowz" must be one of start, window, feature',
      'web/src/help/topics/notepad.md: line 8: unknown key "keyword" (the keys are id, title, kind, feature, covers, slots, keywords, screenshots, edition, home-keywords, stamp)',
      'web/src/help/topics/notepad.md: "keywords:" is missing',
      'web/src/help/topics/todo.md: id "to-do" doesn\'t match the file\'s name (todo.md)',
    ]);
    expect(r.ok).toBe(false);
  });

  it('every link must lead somewhere: topics, headings, glossary terms, pictures, and only help:, shot: or https:', () => {
    edit(topicFile('start'), (s) => `${s}\nSee [a](help:nope), [b](help:glossary#nope), [c](docs/PLAN.md), [d](help:files#nope) and [e](help:files#walkthrough).\n![f](https://example.com/f.png) [g](https://example.com) [h](help:index) [i](help:glossary)\n`);
    const line = readRel(topicFile('start')).split('\n').findIndex((l) => l.startsWith('See [a]')) + 1;
    const r = checkHelp(dir);
    expect(messages(r)).toEqual([
      `web/src/help/topics/start.md: line ${line}: links to the topic "nope", which doesn't exist (help:nope)`,
      `web/src/help/topics/start.md: line ${line}: the glossary has no term with the anchor #nope (help:glossary#nope)`,
      `web/src/help/topics/start.md: line ${line}: the link "docs/PLAN.md" doesn't work in Help: use help:<topic id>, help:glossary#<term>, shot:<file> or an https:// address`,
      `web/src/help/topics/start.md: line ${line}: the topic "files" has no heading with the anchor #nope`,
      `web/src/help/topics/start.md: line ${line + 1}: the picture "https://example.com/f.png" must be shot:<file name in docs/screenshots/>`,
    ]);
  });

  it('a link or picture whose words wrap onto the next line is checked as the page shows it, at the line it starts on', () => {
    edit(topicFile('start'), (s) => `${s}\nOpen the [Preview\nwindow](help:previw#walkthru), the [error\ninbox](help:glossary#no-such-term).\n\n![The Preview\nwindow](shot:v2-gone.png)\n`);
    const line = readRel(topicFile('start')).split('\n').findIndex((l) => l.startsWith('Open the [Preview')) + 1;
    expect(messages(checkHelp(dir))).toEqual([
      `web/src/help/topics/start.md: line ${line}: links to the topic "previw", which doesn't exist (help:previw)`,
      `web/src/help/topics/start.md: line ${line + 1}: the glossary has no term with the anchor #no-such-term (help:glossary#no-such-term)`,
      `web/src/help/topics/start.md: line ${line + 4}: the screenshot v2-gone.png isn't in docs/screenshots/`,
    ]);
  });

  it('the glossary\'s own links are checked too, and a glossary that is missing is one problem, however many links point at it', () => {
    edit('web/src/help/glossary.md', (s) => `${s}\n## Tab\nSee [x](help:gone).\n`);
    expect(messages(checkHelp(dir))).toEqual(['web/src/help/glossary.md: line 11: links to the topic "gone", which doesn\'t exist (help:gone)']);
    fs.rmSync(path.join(dir, 'web/src/help/glossary.md'));
    const r = checkHelp(dir);
    expect(messages(r)).toEqual(['web/src/help/glossary.md: the glossary is missing: a "## " heading for each term, its definition under it']);
  });

  it('screenshots, inline or listed, must be in docs/screenshots/', () => {
    edit(topicFile('files'), (s) => s.replace('stamp:', 'screenshots: v2-files.png, v2-gone.png\nstamp:').replace('Click it.', 'Click it.\n\n![The window](shot:v2-files.png) ![Old](shot:v2-older.png)'));
    const r = checkHelp(dir);
    expect(messages(r)).toEqual([
      'web/src/help/topics/files.md: screenshots names v2-gone.png, which isn\'t in docs/screenshots/',
      'web/src/help/topics/files.md: line 18: the screenshot v2-older.png isn\'t in docs/screenshots/',
    ]);
  });

  it('a covered file that is gone fails (and the topic is not called out of date for it); Help\'s own ids are refused', () => {
    fs.rmSync(path.join(dir, 'src/terminal.ts'));
    write('src/index.ts', '1');
    write(topicFile('index'), topicText('index'));
    const r = checkHelp(dir);
    expect(messages(r)).toEqual([
      'web/src/help/topics/index.md: "index" is Help\'s own page: give the topic another id',
      'web/src/help/topics/terminal.md: covers src/terminal.ts, which doesn\'t exist',
    ]);
    expect(r.stale.map((s) => s.id)).toEqual(['index']); // never stamped; terminal isn't judged
  });

  it('a topic must have text, and every topic Help must have needs its walk-through', () => {
    edit(topicFile('preview'), (s) => s.slice(0, s.indexOf('# Preview help'))); // only its front matter
    edit(topicFile('files'), (s) => s.replace('## Walkthrough\n1. Do this.\n2. Then that.\n', ''));
    edit(topicFile('notepad'), (s) => s.replace('1. Do this.\n2. Then that.\n', ''));
    write('src/extra.ts', '1');
    write(topicFile('extra'), topicText('extra').replace('## Walkthrough\n1. Do this.\n2. Then that.\n', ''));
    stampTopics(dir, ['extra']);
    const r = checkHelp(dir);
    expect(messages(r)).toEqual([
      'web/src/help/topics/files.md: no "## Walkthrough" section: every window and feature has its walk-through, step by step',
      'web/src/help/topics/notepad.md: its "## Walkthrough" section is empty',
      'web/src/help/topics/preview.md: it has no text after its front matter: write the topic ("# <title>", then How to open it, Walkthrough, What each part does, Tips and limits, Related)',
    ]);
    expect(r.ok).toBe(false);
    // A topic Help doesn't have to have only gets a note about it.
    expect(warnings(r)).toEqual([
      'web/src/help/topics/extra.md: no "## Walkthrough" section',
      'web/src/help/topics/extra.md: "extra" isn\'t in manifest.ts, so the contents show it after the listed feature topics',
    ]);
    expect(sectionHasText('## Walkthrough\n### Step one\n\n## Next', 'Walkthrough')).toBe(false);
    expect(sectionHasText('## Walkthrough\n### Step one\nDo it.', 'walkthrough')).toBe(true);
    expect(sectionHasText('- ## Walkthrough\n  1. In a list', 'Walkthrough')).toBeNull(); // a section is a top-level heading
  });

  it('a walk-through of only a rule, an empty code block or an empty item is empty: only blocks with something to read count', () => {
    const empty = { rule: '---', code: '```\n```', item: '- ', blankItems: '1. \n2. ', quote: '> ', table: '| |\n|---|\n| |', marks: '**  **' };
    for (const [what, md] of Object.entries(empty)) expect(sectionHasText(`## Walkthrough\n${md}\n\n## Next`, 'Walkthrough'), what).toBe(false);
    const read = {
      paragraph: 'Open it.', item: '1. Open it.', nested: '- \n  - Open it.', table: '| Step |\n|---|\n| Open it |', quote: '> Open it.', code: '```\nnpm run dev\n```', digits: '1. 7443',
    };
    for (const [what, md] of Object.entries(read)) expect(sectionHasText(`## Walkthrough\n${md}\n\n## Next`, 'Walkthrough'), what).toBe(true);
    // In the check: each one fails a topic Help must have, as an empty walk-through.
    edit(topicFile('files'), (s) => s.replace('1. Do this.\n2. Then that.\n', '---\n'));
    edit(topicFile('notepad'), (s) => s.replace('1. Do this.\n2. Then that.\n', '```\n```\n'));
    edit(topicFile('preview'), (s) => s.replace('1. Do this.\n2. Then that.\n', '- \n'));
    expect(messages(checkHelp(dir))).toEqual([
      'web/src/help/topics/files.md: its "## Walkthrough" section is empty',
      'web/src/help/topics/notepad.md: its "## Walkthrough" section is empty',
      'web/src/help/topics/preview.md: its "## Walkthrough" section is empty',
    ]);
  });

  it('what is only worth a look doesn\'t fail the check', () => {
    write('src/extra.ts', '1');
    write(topicFile('extra'), topicText('extra'));
    stampTopics(dir, ['extra']);
    edit(topicFile('files'), (s) => s.replace('kind: window', 'kind: feature'));
    edit(topicFile('todo'), (s) => s.replace('## Tips and limits', '## Tips'));
    edit(topicFile('home'), (s) => s.replace('# Home help', '# Home page'));
    const r = checkHelp(dir);
    expect(r.ok).toBe(true);
    expect(warnings(r)).toEqual([
      'web/src/help/topics/extra.md: "extra" isn\'t in manifest.ts, so the contents show it after the listed feature topics',
      'web/src/help/topics/files.md: kind is feature, but manifest.ts lists it under Windows (window), where the contents show it',
      'web/src/help/topics/home.md: its heading "# Home page" differs from its title "Home help"',
      'web/src/help/topics/todo.md: no "## Tips and limits" section',
    ]);
    expect(formatReport(r)).toContain('Worth a look (not failing the check, 4):');
  });
});

describe('a feature\'s own topic and the slots shared topics explain', () => {
  const NOTES = ['server/src/features/notes/', 'web/src/features/notes/'];
  const feature = (covers: string[], extra = '') => topicText('notes', covers).replace('kind: feature', `kind: feature\nfeature: notes${extra}`);
  /** A feature "notes" with a folder on each side, and its topic. */
  function addNotes(covers = NOTES, extra = '') {
    write('server/src/features/notes/index.ts', 'export const x = 1;\n');
    write('web/src/features/notes/index.ts', 'export const x = 1;\n');
    write(topicFile('notes'), feature(covers, extra));
    stampTopics(dir, ['notes']);
  }
  const TYPES = "export interface SlotProps {\n  /** one */\n  'changes.tab': { cwd: string };\n  'changes.banner': { cwd: string };\n  'home.card': Record<string, never>;\n}\nexport type SlotName = keyof SlotProps;\n";
  const claim = (id: string, slots: string) => edit(topicFile(id), (s) => s.replace('stamp:', `slots: ${slots}\nstamp:`));

  it('a feature topic that covers only its own folders passes, and its stamp is its own', () => {
    addNotes();
    expect(messages(checkHelp(dir))).toEqual([]);
    expect(checkHelp(dir).ok).toBe(true);
    // Editing the feature stales its own topic only.
    write('web/src/features/notes/index.ts', 'export const x = 2;\n');
    expect(checkHelp(dir).stale.map((x) => x.id)).toEqual(['notes']);
  });

  it('a feature topic covering anything outside its own folders fails, naming the folders it may cover', () => {
    addNotes([...NOTES, 'src/shared.ts']);
    expect(messages(checkHelp(dir))).toEqual([
      'web/src/help/topics/notes.md: covers src/shared.ts, but it is the topic of the feature "notes", which covers only its own folders (server/src/features/notes/, web/src/features/notes/, server/src/homeFeatures/notes/, web/src/homeFeatures/notes/): a shared file belongs to the shared topic that describes it',
    ]);
  });

  it('a feature topic must list its folders; another feature\'s folder is not its own', () => {
    addNotes(NOTES);
    write('web/src/features/other/index.ts', 'x\n');
    write(topicFile('notes'), feature(['web/src/features/other/']));
    expect(messages(checkHelp(dir))[0]).toMatch(/covers web\/src\/features\/other\/, but it is the topic of the feature "notes"/);
  });

  it('a shared topic never covers inside a feature\'s folder, and a home-only feature\'s topic says edition: home', () => {
    addNotes();
    edit(topicFile('files'), (s) => s.replace('  - src/shared.ts', '  - src/shared.ts\n  - web/src/features/notes/'));
    expect(messages(checkHelp(dir))).toEqual(['web/src/help/topics/files.md: covers web/src/features/notes/, inside the folder of the feature "notes": only that feature\'s own topic (feature: notes) covers its folders']);
    edit(topicFile('files'), (s) => s.replace('\n  - web/src/features/notes/', ''));
    write('server/src/homeFeatures/notes/index.ts', 'x\n');
    write(topicFile('notes'), feature(['server/src/homeFeatures/notes/']));
    expect(messages(checkHelp(dir))).toEqual(['web/src/help/topics/notes.md: covers server/src/homeFeatures/notes/, a home-only feature\'s folder, so the topic says "edition: home"']);
    write(topicFile('notes'), feature(['server/src/homeFeatures/notes/'], '\nedition: home'));
    stampTopics(dir, ['notes']);
    expect(messages(checkHelp(dir))).toEqual([]);
  });

  it('the kit\'s own files directly under features/ are not a feature\'s folder', () => {
    write('web/src/features/state.ts', 'x\n');
    edit(topicFile('features'), (s) => s.replace('  - src/shared.ts', '  - src/shared.ts\n  - web/src/features/state.ts'));
    stampTopics(dir, ['features']);
    expect(messages(checkHelp(dir))).toEqual([]);
  });

  it('a shared topic covering a parent folder does not cover the feature folders in it: the feature stays uncovered, and the cover is refused', () => {
    write('web/src/features/notes/index.ts', 'export const x = 1;\n');
    write('server/src/features/notes/index.ts', 'export const x = 1;\n');
    edit(topicFile('files'), (s) => s.replace('  - src/shared.ts', '  - src/shared.ts\n  - web/src/features/'));
    stampTopics(dir, ['files']);
    const r = checkHelp(dir);
    expect(messages(r)).toEqual(['web/src/help/topics/files.md: covers the folder web/src/features/, which holds the folder of the feature "notes": list the files you mean, or a folder with no feature folder in it (a feature\'s folders are covered by its own topic only)']);
    expect(r.uncovered.map((u) => u.file)).toEqual(['server/src/features/notes/index.ts', 'web/src/features/notes/index.ts']);
    expect(r.ok).toBe(false);
    // The feature's own topic covers them, whatever else says.
    write(topicFile('notes'), feature(NOTES));
    stampTopics(dir, ['notes']);
    expect(checkHelp(dir).uncovered).toEqual([]);
  });

  it('NOT_IN_HELP may not name a feature folder, a file in one, or a folder holding one', () => {
    write('web/src/features/notes/index.ts', 'export const x = 1;\n');
    write('web/src/win/parts/other.ts', 'x\n');
    const why = (e: string) => featureExemptions(dir, [e]);
    expect(why('web/src/features/notes/')).toEqual(['NOT_IN_HELP lists web/src/features/notes/, which is inside the folder of the feature "notes": a feature\'s folders have their own topic (feature: <id>), never an exemption']);
    expect(why('web/src/features/notes/index.ts')).toHaveLength(1);
    expect(why('web/src/features/')).toEqual(['NOT_IN_HELP lists web/src/features/, which holds the folder of the feature "notes": a feature\'s folders have their own topic (feature: <id>), never an exemption']);
    expect(why('web/src/')).toHaveLength(1);
    // The kit's own files under features/ and everything else stay exemptable, and the app's own list is clean.
    expect(why('web/src/features/types.ts')).toEqual([]);
    expect(why('web/src/win/parts/other.ts')).toEqual([]);
    expect(featureExemptions(REPO, Object.keys(NOT_IN_HELP))).toEqual([]);
  });

  it('one topic per feature, and its id is the feature\'s (a window kind\'s for a window it adds)', () => {
    addNotes();
    // files is a window kind in the fixture, so a topic with that id may belong to a feature; but not a second topic for notes.
    write(topicFile('files'), topicText('files', NOTES).replace('kind: window', 'kind: window\nfeature: notes'));
    stampTopics(dir, ['files']);
    expect(messages(checkHelp(dir))).toEqual(['web/src/help/topics/files.md: the feature "notes" has more than one topic (files and notes): one topic per feature']);
    // An id that is neither the feature's nor a window kind's.
    write(topicFile('files'), topicText('files'));
    write(topicFile('todo'), topicText('todo', NOTES).replace('kind: window', 'kind: window\nfeature: notes'));
    stampTopics(dir, ['todo']);
    expect(messages(checkHelp(dir))).toContain('web/src/help/topics/todo.md: it is the topic of the feature "notes", so its id is "notes" (or, for a window the feature adds, that window kind\'s id from web/src/win/viewKinds.ts), not "todo"');
  });

  it('a feature topic has no slots: line, and edition: home belongs to a home-only feature', () => {
    addNotes(NOTES, '\nslots: home.card');
    expect(messages(checkHelp(dir))).toContain('web/src/help/topics/notes.md: slots belongs to the shared topic of a screen, not to the topic of a feature (notes): take it out');
    addNotes(NOTES, '\nedition: home');
    expect(messages(checkHelp(dir))).toContain('web/src/help/topics/notes.md: it says "edition: home" but covers server/src/features/notes/ and web/src/features/notes/, which both editions have: only a home-only feature\'s topic says it');
  });

  it('reads the slot names from SlotProps', () => {
    expect(slotNames(TYPES)).toEqual(['changes.tab', 'changes.banner', 'home.card']);
    expect(slotNames('const nothing = 1;')).toEqual([]);
    expect(slotNames(fs.readFileSync(path.join(REPO, 'web/src/features/types.ts'), 'utf8')).length).toBeGreaterThan(20);
  });

  it('every slot is named by exactly one topic, and a topic names only real slots', () => {
    write('web/src/features/types.ts', TYPES);
    claim('files', 'changes.tab');
    expect(messages(checkHelp(dir))).toEqual(['web/src/features/types.ts: the slot changes.banner is named by no topic: add it to "slots:" in the front matter of the topic of the screen it is on']);
    claim('todo', 'changes.banner, changes.tab, gadget.nothing');
    expect(messages(checkHelp(dir))).toEqual([
      'web/src/help/topics/todo.md: slots names gadget.nothing, which is no slot (the slots are in SlotProps, web/src/features/types.ts)',
      'web/src/help/topics: the slot changes.tab is named by files and todo: one topic explains each slot',
    ]);
    edit(topicFile('todo'), (s) => s.replace('changes.banner, changes.tab, gadget.nothing', 'changes.banner'));
    expect(messages(checkHelp(dir))).toEqual([]);
  });

  it('types that cannot be read are an error, never a silent skip; a key that is no slot name is refused', () => {
    fs.rmSync(path.join(dir, 'web/src/features/types.ts'));
    expect(messages(checkHelp(dir))).toContain('web/src/features/types.ts: the feature kit\'s types are missing: every slot (SlotProps) has to be read from here');
    write('web/src/features/types.ts', '// nothing here\n');
    expect(messages(checkHelp(dir))).toContain('web/src/features/types.ts: couldn\'t read the slots (SlotProps) from it: update slotNames in web/src/help/helpCheck.ts');
    write('web/src/features/types.ts', FIXTURE_TYPES.replace("'home.card'", "'home.card': Record<string, never>;\n  'Bad Name'"));
    expect(messages(checkHelp(dir))).toEqual(['web/src/features/types.ts: "Bad Name" in SlotProps isn\'t a slot\'s name: write it <screen>.<spot>, like changes.tab']);
  });

  it('a slot is explained by a topic of both editions', () => {
    edit(topicFile('home'), (s) => s.replace('stamp:', 'edition: home\nstamp:'));
    expect(messages(checkHelp(dir))).toEqual(['web/src/help/topics/home.md: slots names home.card, but the topic is only for the home edition: a slot\'s topic is in both, since the other edition\'s Help would have nothing to explain it']);
  });

  it('the app\'s own SlotProps and topics agree (every slot has its topic)', () => {
    const r = checkHelp(REPO);
    expect(messages(r).filter((m) => /slot/.test(m))).toEqual([]);
  });
});

describe('the code Help must account for (WATCHED)', () => {
  it('a new code file no topic covers fails, named with the topics that cover its folder; NOT_IN_HELP lets plumbing be', () => {
    write('web/src/win/parts/Gadget.tsx', 'export default function Gadget() { return null; }\n');
    write('web/src/win/parts/Gadget.test.tsx', '// tests never count\n');
    write('server/src/routes/gadget.ts', 'export {};\n');
    write('web/src/win/parts/Known.tsx', '1');
    edit(topicFile('files'), (s) => s.replace('  - src/shared.ts', '  - src/shared.ts\n  - web/src/win/parts/Known.tsx'));
    stampTopics(dir, ['files']);
    const r = checkHelp(dir);
    expect(r.uncovered).toEqual([
      { file: 'server/src/routes/gadget.ts', near: [] },
      { file: 'web/src/win/parts/Gadget.tsx', near: ['files'] },
    ]);
    expect(r.ok).toBe(false);
    expect(messages(r)).toEqual([]);
    const text = formatReport(r);
    expect(text).toContain('Code no help topic covers (2): add each file, or its folder (with a / at the end), to the covers of the');
    expect(text).toContain('list it in NOT_IN_HELP in web/src/help/notInHelp.ts with the reason:\n  server/src/routes/gadget.ts\n  web/src/win/parts/Gadget.tsx (the topics covering its folder: files)');
    expect(text).toMatch(/; 0 missing topics, 2 files no topic covers, 0 coverage problems, 0 out of date: FAILED$/);
    // NOT_IN_HELP's own entries (written in beforeEach) never show up, and one that is gone is worth a look.
    expect(r.uncovered.map((u) => u.file).some((f) => Object.keys(NOT_IN_HELP).some((e) => f.startsWith(e)))).toBe(false);
    fs.rmSync(path.join(dir, 'web/src/win/screens/testkit.ts'));
    expect(warnings(checkHelp(dir))).toEqual(['web/src/help/notInHelp.ts: NOT_IN_HELP lists web/src/win/screens/testkit.ts, which doesn\'t exist: take it out']);
  });

  it('watches all the code behind what Help describes: a new server service, lib or web helper, or bridge mod file no topic covers fails', () => {
    // The review of help/ui-r: changing contextGauge.ts's zones or browserProxy.ts's blocked ports passed, because only
    // web/src/win/, web/src/panels/, web/src/shell/ and server/src/routes/ were watched.
    write('server/src/services/contextGauge.ts', 'export const zoneOf = (p: number) => (p >= 90 ? \'red\' : p >= 70 ? \'yellow\' : \'green\');\n');
    write('server/src/services/contextGauge.test.ts', '// tests never count\n');
    write('server/src/lib/limits.ts', 'export const MAX = 1;\n');
    write('web/src/lib/links.ts', 'export {};\n');
    write('web/src/components/Pill.tsx', 'export {};\n');
    write('mods/codeworks-bridge/hooks/lib.ts', 'export {};\n');
    write('web/src/help/topics/notes.txt', 'Help\'s own text is never code\n');
    let r = checkHelp(dir);
    expect(r.uncovered.map((u) => u.file)).toEqual([
      'mods/codeworks-bridge/hooks/lib.ts', 'server/src/lib/limits.ts', 'server/src/services/contextGauge.ts', 'web/src/components/Pill.tsx', 'web/src/lib/links.ts',
    ]);
    expect(r.ok).toBe(false);
    expect(formatReport(r)).toContain('\n  server/src/services/contextGauge.ts\n');
    // Covered, a change to it makes its topic out of date, as for any covered file.
    edit(topicFile('sessions'), (s) => s.replace('  - src/shared.ts', '  - src/shared.ts\n  - server/src/services/contextGauge.ts\n  - server/src/lib/\n  - web/src/lib/links.ts\n  - web/src/components/\n  - mods/codeworks-bridge/hooks/'));
    stampTopics(dir, ['sessions']);
    r = checkHelp(dir);
    expect(r.uncovered).toEqual([]);
    expect(r.ok).toBe(true);
    edit('server/src/services/contextGauge.ts', (s) => s.replace('p >= 90', 'p >= 95'));
    r = checkHelp(dir);
    expect(r.stale.map((s) => s.id)).toEqual(['sessions']);
  });

  it('a folder in covers stands for every file in it: a change to one, or a new one, makes the topic out of date (tests aside)', () => {
    write('web/src/win/control/Plugins.tsx', 'export const label = "Add plugin";\n');
    write('web/src/win/control/lib.ts', 'export const x = 1;\n');
    write(topicFile('control'), topicText('control', ['web/src/win/control/', 'src/control.ts']));
    expect(stampTopics(dir, ['control']).problems).toEqual([]);
    let r = checkHelp(dir);
    expect(r.ok).toBe(true);
    expect(currentStamp(dir, ['web/src/win/control/'])).toBe(stampOf([
      { path: 'web/src/win/control/Plugins.tsx', data: 'export const label = "Add plugin";\n' }, { path: 'web/src/win/control/lib.ts', data: 'export const x = 1;\n' },
    ]));

    write('web/src/win/control/lib.test.ts', '// a test changes nothing Help says\n');
    expect(checkHelp(dir).ok).toBe(true);

    git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'help');
    edit('web/src/win/control/Plugins.tsx', (s) => s.replace('Add plugin', 'Install plugin'));
    write('web/src/win/control/Catalog.tsx', 'export {};\n');
    r = checkHelp(dir);
    expect(r.stale.map((s) => [s.id, s.changed])).toEqual([['control', ['web/src/win/control/Catalog.tsx', 'web/src/win/control/Plugins.tsx']]]);
    expect(formatReport(r)).toContain('control (web/src/help/topics/control.md): web/src/win/control/Catalog.tsx, web/src/win/control/Plugins.tsx changed since the topic was last checked.');
    stampTopics(dir, ['control']);
    expect(checkHelp(dir).ok).toBe(true);
  });

  it('Help\'s own text is never covered: a topic covering web/src/help/ keeps its stamp, and a topic file in covers is refused', () => {
    write('web/src/help/format.ts', 'export {};\n');
    edit(topicFile('files'), (s) => s.replace('  - src/shared.ts', '  - src/shared.ts\n  - web/src/help/'));
    expect(stampTopics(dir, 'all').problems).toEqual([]);
    // Stamping wrote into web/src/help/topics/, which the folder doesn't count, so nothing went out of date doing it.
    expect(checkHelp(dir).ok).toBe(true);
    edit(topicFile('notepad'), (s) => s.replace('  - src/shared.ts', '  - src/shared.ts\n  - web/src/help/topics/files.md'));
    expect(messages(checkHelp(dir))).toEqual(['web/src/help/topics/notepad.md: covers web/src/help/topics/files.md, which is Help\'s own text, not code: take it out']);
  });

  it('a folder in covers must be there and have files; a folder written without its / is named', () => {
    fs.mkdirSync(path.join(dir, 'web/src/win/empty'), { recursive: true });
    write('web/src/win/empty/only.test.ts', '1');
    write('web/src/win/control/Plugins.tsx', '1');
    edit(topicFile('files'), (s) => s.replace('  - src/shared.ts', '  - src/shared.ts\n  - web/src/win/gone/\n  - web/src/win/empty/\n  - web/src/win/control'));
    const r = checkHelp(dir);
    expect(messages(r)).toEqual([
      'web/src/help/topics/files.md: covers the folder web/src/win/gone/, which doesn\'t exist',
      'web/src/help/topics/files.md: covers the folder web/src/win/empty/, which has no files (tests aside)',
      'web/src/help/topics/files.md: covers web/src/win/control, which is a folder: write it as web/src/win/control/',
    ]);
    expect(r.stale.map((s) => s.id)).toEqual([]); // not judged until its covers are right
    expect(stampTopics(dir, ['files']).problems).toEqual(['files: covers web/src/win/gone/, web/src/win/empty/, web/src/win/control, which doesn\'t exist; fix covers first']);
  });
});

describe('freshness', () => {
  it('a stamp is a short sha256 of the covered files\' paths and bytes, in path order', () => {
    const a = stampOf([{ path: 'b.ts', data: '2' }, { path: 'a.ts', data: '1' }]);
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(stampOf([{ path: 'a.ts', data: '1' }, { path: 'b.ts', data: '2' }])).toBe(a);
    expect(stampOf([{ path: 'a.ts', data: '1' }, { path: 'b.ts', data: '3' }])).not.toBe(a);
    expect(stampOf([{ path: 'a.ts', data: '1' }, { path: 'c.ts', data: '2' }])).not.toBe(a);
    expect(currentStamp(dir, ['src/start.ts', 'src/shared.ts'])).toBe(parseTopic(readRel(topicFile('start'))).stamp);
    expect(currentStamp(dir, ['src/gone.ts'])).toBeNull();
  });

  it('a covered file that changed makes its topics out of date, named with what to do', () => {
    edit('src/preview.ts', (s) => `${s}// changed\n`);
    const r = checkHelp(dir);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([]);
    expect(r.stale.map((s) => s.id)).toEqual(['preview']);
    expect(r.stale[0].changed).toBeNull(); // not a git repo: can't tell which of its files
    const text = formatReport(r);
    expect(text).toContain('Help topics out of date (1):\n  preview (web/src/help/topics/preview.md): one or more of the files it covers changed since it was last checked: src/preview.ts, src/shared.ts.\n    Update the topic if the change affects it, then run: npm run help:stamp -- preview');
    edit('src/shared.ts', (s) => `${s}// shared changed\n`);
    expect(checkHelp(dir).stale).toHaveLength(REQUIRED_IDS.length);
  });

  it('names the glossary terms that link to an out-of-date topic, and says to search Help for the old value', () => {
    // The glossary has no stamp: a term repeating a limit (the Scrollback term's 10,000 lines) goes stale with the topic
    // it links to, so the report names it under that topic.
    edit('web/src/help/glossary.md', (s) => `${s}\n## Scrollback\nThe last 10,000 lines. See: [Terminal](help:terminal), [Files](help:files)\n`);
    edit('src/files.ts', (s) => `${s}// changed\n`);
    edit('src/terminal.ts', (s) => `${s}// changed\n`);
    edit('src/notepad.ts', (s) => `${s}// changed\n`);
    const r = checkHelp(dir);
    expect(r.stale.map((s) => [s.id, s.terms])).toEqual([['files', ['Port', 'Scrollback']], ['notepad', []], ['terminal', ['Scrollback']]]);
    const text = formatReport(r);
    expect(text).toContain('    Update the topic if the change affects it, then run: npm run help:stamp -- files\n    Glossary terms that link to it, which may say the same thing: Port, Scrollback\n');
    expect(text).toContain('npm run help:stamp -- notepad\n  terminal');
    expect(text).toContain('    Glossary terms that link to it, which may say the same thing: Scrollback\n');
    expect(text).toContain('  Other topics and the glossary may state the same value or name: before stamping, search them for the old one\n'
      + '  (grep -rn "<old value>" web/src/help/topics web/src/help/glossary.md) and correct every place that says it.\n');
    // Nothing out of date: no such lines.
    stampTopics(dir, 'all');
    expect(formatReport(checkHelp(dir))).not.toMatch(/Glossary terms|grep -rn/);
  });

  it('line ends: the same text with Windows line ends (a checkout with core.autocrlf) makes the same stamp; binary files count as they are', () => {
    expect(stampOf([{ path: 'a.ts', data: 'one\r\ntwo\r\n' }])).toBe(stampOf([{ path: 'a.ts', data: 'one\ntwo\n' }]));
    expect(stampOf([{ path: 'a.ts', data: 'one\rtwo' }])).not.toBe(stampOf([{ path: 'a.ts', data: 'one\ntwo' }])); // a lone CR is text
    const bin = Buffer.from([0x89, 0x50, 0x00, 0x0d, 0x0a, 0x1a]);
    expect(canonical(bin)).toBe(bin);
    expect(canonical(Buffer.from('a\r\nb\r\n')).toString()).toBe('a\nb\n');
    git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'help');
    // Every covered file rewritten with CR LF, as a Windows checkout writes them: nothing is out of date.
    for (const id of REQUIRED_IDS) edit(`src/${id}.ts`, (s) => s.replace(/\n/g, '\r\n'));
    edit('src/shared.ts', (s) => s.replace(/\n/g, '\r\n'));
    expect(checkHelp(dir).ok).toBe(true);
    // A real change is still one, and git still names only that file.
    edit('src/preview.ts', (s) => `${s}// changed\r\n`);
    expect(checkHelp(dir).stale.map((s) => [s.id, s.changed])).toEqual([['preview', ['src/preview.ts']]]);
  });

  it('a topic never stamped is out of date too', () => {
    edit(topicFile('files'), (s) => s.replace(/^stamp: .*$/m, 'stamp:'));
    const r = checkHelp(dir);
    expect(r.stale.map((s) => [s.id, s.stamp])).toEqual([['files', '']]);
    expect(formatReport(r)).toContain('files (web/src/help/topics/files.md): it has no stamp yet, so nobody has checked it against src/files.ts, src/shared.ts.');
  });

  it('in a git repo it names exactly the files that changed since the stamp was committed', () => {
    git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'help');
    edit('src/preview.ts', (s) => `${s}// changed\n`);
    const r = checkHelp(dir);
    expect(r.stale.map((s) => [s.id, s.changed])).toEqual([['preview', ['src/preview.ts']]]);
    expect(formatReport(r)).toContain('preview (web/src/help/topics/preview.md): src/preview.ts changed since the topic was last checked.');
    // Committed with the change: still the file since the stamp's commit.
    git('commit', '-qam', 'change');
    expect(checkHelp(dir).stale[0].changed).toEqual(['src/preview.ts']);
    // A stamp written but never committed: git can't tell.
    stampTopics(dir, ['preview']);
    edit('src/preview.ts', (s) => `${s}// again\n`);
    const stale = checkHelp(dir).stale[0];
    expect(changedSinceStamp(dir, topicFile('preview'), stale.stamp, stale.covers)).toBeNull();
  });
});

describe('stamping', () => {
  it('writes a fresh stamp into the named topics only, after which the check passes', () => {
    edit('src/shared.ts', (s) => `${s}// changed\n`);
    const before = readRel(topicFile('files'));
    const r = stampTopics(dir, ['preview', 'files']);
    expect(r.problems).toEqual([]);
    expect(r.stamped.map((s) => s.id)).toEqual(['preview', 'files']);
    const after = readRel(topicFile('files'));
    expect(after.split('\n').filter((l, i) => l !== before.split('\n')[i])).toEqual([`stamp: ${r.stamped[1].stamp}`]);
    expect(checkHelp(dir).stale.map((s) => s.id)).not.toContain('files');
    expect(stampTopics(dir, 'all').stamped).toHaveLength(REQUIRED_IDS.length);
    expect(checkHelp(dir).ok).toBe(true);
    expect(stampTopics(dir, ['files']).stamped[0]).toMatchObject({ id: 'files', stamp: r.stamped[1].stamp, was: r.stamped[1].stamp });
  });

  it('a topic file with mixed line ends keeps all its text when stamped', () => {
    // Windows line ends on the first line and the line before "stamp:" only, the rest Unix: stamping once deleted the text.
    const lines = readRel(topicFile('files')).replace(/^stamp: .*$/m, 'stamp:').split('\n');
    const at = lines.findIndex((l) => l === 'stamp:') - 1;
    write(topicFile('files'), lines.map((l, i) => (i === 0 || i === at ? `${l}\r` : l)).join('\n'));
    const before = readRel(topicFile('files'));
    const r = stampTopics(dir, ['files']);
    expect(r.problems).toEqual([]);
    const after = readRel(topicFile('files'));
    expect(after).toBe(before.replace(/^stamp:$/m, `stamp: ${r.stamped[0].stamp}`));
    expect(after.split('\n')).toHaveLength(before.split('\n').length);
    expect(checkHelp(dir).ok).toBe(true);
  });

  it('refuses a topic it can\'t stamp, and says why', () => {
    fs.rmSync(path.join(dir, 'src/terminal.ts'));
    edit(topicFile('notepad'), (s) => s.replace(/^stamp:.*\n/m, ''));
    const before = readRel(topicFile('terminal'));
    const r = stampTopics(dir, ['terminal', 'notepad', 'nope']);
    expect(r.stamped).toEqual([]);
    expect(r.problems).toEqual([
      'no topic "nope" (web/src/help/topics/nope.md)',
      'terminal: covers src/terminal.ts, which doesn\'t exist; fix covers first',
      'notepad: no "stamp:" line in its front matter',
    ]);
    expect(readRel(topicFile('terminal'))).toBe(before);
  });
});

describe('the command (npm run help:check / help:stamp)', () => {
  const run = (...args: string[]) => spawnSync(path.join(REPO, 'node_modules/.bin/tsx'), [path.join(REPO, 'scripts/help-check.ts'), '--root', dir, ...args], { encoding: 'utf8', timeout: 60_000 });

  it('passes, fails with the topic and the command to run, stamps, and passes again', () => {
    let r = run();
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/PASSED/);
    edit('src/preview.ts', (s) => `${s}// changed\n`);
    r = run();
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('Update the topic if the change affects it, then run: npm run help:stamp -- preview');
    r = run('--stamp', 'preview');
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^preview: stamped [0-9a-f]{12} \(was [0-9a-f]{12}\)$/m);
    expect(run().status).toBe(0);
    r = run('--stamp');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('npm run help:stamp -- <id>');
    expect(run('--stamp', 'nope').status).toBe(1);
    write('web/src/panels/New/index.tsx', '1');
    r = run();
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('  web/src/panels/New/index.tsx\n');
  }, 60_000);
});
