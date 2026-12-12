// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boxWords, dropHiddenShots, helpForEdition, markerProblems, stripHomeOnly, topicEdition } from './edition';
import { buildContent, parseTopic, findLinks, parseHref } from './format';
import helpShots, { shotFile } from './shotsPlugin';
import { PROFILE } from '../profile';

// Help for the two editions: a topic with `edition: home` and passages between home-only markers are in the home build and
// left out of the clean one, links to what was left out become plain words, and "this server" reads "this server" there.

const fm = (id: string, extra = '') => ['---', `id: ${id}`, `title: ${id} topic`, 'kind: window', 'covers:', `  - web/src/${id}.tsx`, 'keywords: x', ...(extra ? [extra] : []), 'stamp:', '---', ''].join('\n');
const FILES = {
  './topics/phone.md': `${fm('phone', 'edition: home')}# Phone\nThe test phone.\n`,
  './topics/files.md': `${fm('files')}# Files
Open the [Phone window](help:phone) or the [Files window](help:files#walkthrough).

## Walkthrough
Everything runs on this server. This server's disk holds it.

<!-- home-only -->
## Home extras
The home edition's own sign-in extras. See [extras](help:files#home-extras).
<!-- /home-only -->

- First item
- Runs on this server
`,
};
const GLOSSARY = `# Glossary\n\n## Worksheet\nA tab. See [Kiosk](help:glossary#kiosk) and [Tab](help:glossary#tab).\n\n<!-- home-only -->\n## Kiosk\nThe owner's own kiosk app.\n<!-- /home-only -->\n\n## Tab\nA page.\n`;

describe('home-only markers', () => {
  it('the home edition drops only the two marker lines', () => {
    const t = 'a\n<!-- home-only -->\nb\n<!-- /home-only -->\nc';
    expect(stripHomeOnly(t, 'home')).toBe('a\nb\nc');
    expect(stripHomeOnly(t, 'clean')).toBe('a\nc');
  });

  it('the home help keeps every topic and the text between markers', () => {
    const h = helpForEdition(FILES, GLOSSARY, 'home');
    expect(Object.keys(h.files)).toEqual(['./topics/phone.md', './topics/files.md']);
    expect(h.files['./topics/files.md']).toContain("own sign-in extras");
    expect(h.files['./topics/files.md']).not.toContain('home-only');
    expect(h.files['./topics/files.md']).toContain('This server');
    expect(h.glossary).toContain('## Kiosk');
  });
});

describe('the clean edition', () => {
  const clean = helpForEdition(FILES, GLOSSARY, 'clean');

  it('leaves out a topic whose front matter says edition: home, and the passages in markers', () => {
    expect(topicEdition(FILES['./topics/phone.md'])).toBe('home');
    expect(topicEdition(FILES['./topics/files.md'])).toBeNull();
    expect(Object.keys(clean.files)).toEqual(['./topics/files.md']);
    expect(clean.files['./topics/files.md']).not.toMatch(/own sign-in extras|Home extras/);
    expect(clean.glossary).not.toContain('## Kiosk');
    expect(clean.glossary).not.toContain('assistant app');
    expect(clean.glossary).toContain('## Tab');
  });

  it('turns links to what was left out (a topic, a heading in it, a glossary term) into plain words, and keeps the others', () => {
    const t = clean.files['./topics/files.md'];
    expect(t).toContain('Open the Phone window or the [Files window](help:files#walkthrough).');
    expect(clean.glossary).toContain('See Kiosk and [Tab](help:glossary#tab).');
  });

  it('every help: link left in the clean help leads somewhere that is there', () => {
    const content = buildContent(clean.files, clean.glossary);
    const anchors = new Set(content.glossary!.terms.map((x) => x.anchor));
    for (const [file, text] of Object.entries(clean.files)) {
      for (const l of findLinks(parseTopic(text, file).body)) {
        const t = parseHref(l.href);
        if (t.kind === 'topic') expect(content.byId.has(t.id)).toBe(true);
        if (t.kind === 'glossary' && t.anchor) expect(anchors.has(t.anchor)).toBe(true);
      }
    }
  });

  it('the contents and the index hold no home-only topic or term', () => {
    const content = buildContent(clean.files, clean.glossary);
    expect(content.topics.map((x) => x.id)).toEqual(['files']);
    expect(content.groups.flatMap((g) => g.topics.map((x) => x.id))).toEqual(['files']);
    expect(JSON.stringify(content.index)).not.toMatch(/phone|kiosk/i);
  });

  
  it.skipIf(PROFILE.edition === 'clean')('says "this server" for the home box name, capitalised at the start of a sentence, item or heading', () => {
    expect(boxWords('Runs on this server. This server has two.\n- this server item\n## this server\nthis server\'s disk | this server')).toBe(
      "Runs on this server. This server has two.\n- This server item\n## This server\nThis server's disk | This server");
    expect(clean.files['./topics/files.md']).toContain('Everything runs on this server. This server\'s disk holds it.');
    expect(clean.files['./topics/files.md']).toContain('- Runs on this server');
  });
});

describe('clean-only markers and clean-only topics (the home build leaves them out)', () => {
  const CLEAN_FILES = {
    './topics/start.md': `${fm('start')}# Start
Sign in at the [Welcome page](help:welcome) or the [Start](help:start#walkthrough).

## Walkthrough
<!-- home-only -->
Your password, Sam.
<!-- /home-only -->
<!-- clean-only -->
Your temporary password.
<!-- /clean-only -->
Shared line.

<!-- clean-only -->
## Clean extras
Only on a new server. See [extras](help:start#clean-extras) and [Setup](help:glossary#setup).
<!-- /clean-only -->
`,
    './topics/welcome.md': `${fm('welcome', 'edition: clean')}# Welcome\nSet up.\n`,
  };
  const CLEAN_GLOSSARY = '# Glossary\n\n## Worksheet\nA tab. See [Setup](help:glossary#setup).\n\n<!-- clean-only -->\n## Setup\nThe first-time steps.\n<!-- /clean-only -->\n';

  it('a clean-only passage is kept (markers dropped) in the clean edition and left out of the home one, the home-only one the other way round', () => {
    const t = 'a\n<!-- home-only -->\nh\n<!-- /home-only -->\n<!-- clean-only -->\nc\n<!-- /clean-only -->\nz';
    expect(stripHomeOnly(t, 'home')).toBe('a\nh\nz');
    expect(stripHomeOnly(t, 'clean')).toBe('a\nc\nz');
  });

  it('a topic with edition: clean is in the clean build only; its links in the home build become plain words', () => {
    expect(topicEdition(CLEAN_FILES['./topics/welcome.md'])).toBe('clean');
    expect(parseTopic(CLEAN_FILES['./topics/welcome.md'], 'welcome').edition).toBe('clean');
    expect(parseTopic(CLEAN_FILES['./topics/welcome.md'], 'welcome').problems).toEqual([]);
    const home = helpForEdition(CLEAN_FILES, CLEAN_GLOSSARY, 'home');
    expect(Object.keys(home.files)).toEqual(['./topics/start.md']);
    expect(home.files['./topics/start.md']).toContain('Sign in at the Welcome page or the [Start](help:start#walkthrough).');
    const clean = helpForEdition(CLEAN_FILES, CLEAN_GLOSSARY, 'clean');
    expect(Object.keys(clean.files)).toEqual(['./topics/start.md', './topics/welcome.md']);
    expect(clean.files['./topics/start.md']).toContain('[Welcome page](help:welcome)');
  });

  it('the home text has the home wording only, and none of the clean-only headings, terms or links to them', () => {
    const h = helpForEdition(CLEAN_FILES, CLEAN_GLOSSARY, 'home');
    const t = h.files['./topics/start.md'];
    expect(t).toContain('Your password, Sam.');
    expect(t).toContain('Shared line.');
    expect(t).not.toMatch(/temporary password|Clean extras|clean-only/);
    expect(h.glossary).not.toContain('## Setup');
    expect(h.glossary).toContain('See Setup.');
  });

  it('the clean text has the clean wording only, with no home-only passage', () => {
    const c = helpForEdition(CLEAN_FILES, CLEAN_GLOSSARY, 'clean');
    const t = c.files['./topics/start.md'];
    expect(t).toContain('Your temporary password.');
    expect(t).toContain('## Clean extras');
    expect(t).toContain('[extras](help:start#clean-extras)');
    expect(t).not.toMatch(/Sam|home-only|clean-only/);
    expect(c.glossary).toContain('## Setup');
  });
});

describe('marker problems (the help check reports them)', () => {
  it('well-formed pairs of either kind have none', () => {
    expect(markerProblems('a\n<!-- home-only -->\nb\n<!-- /home-only -->\n<!-- clean-only -->\nc\n<!-- /clean-only -->\n')).toEqual([]);
  });

  it('names an unclosed pair, a stray closing marker, a nested pair and a mismatched close', () => {
    expect(markerProblems('<!-- clean-only -->\nx')).toEqual(['line 1: a clean-only pair is never closed']);
    expect(markerProblems('x\n<!-- /home-only -->')).toEqual(['line 2: a closing home-only marker with no opening one']);
    expect(markerProblems('<!-- home-only -->\n<!-- clean-only -->\n<!-- /clean-only -->\n<!-- /home-only -->')[0]).toMatch(/^line 2: a clean-only pair starts inside the home-only pair that began on line 1/);
    expect(markerProblems('<!-- home-only -->\nx\n<!-- /clean-only -->')[0]).toMatch(/^line 3: the clean-only marker closes a home-only pair/);
  });
});

describe("Help's real files", () => {
  const dir = path.join(import.meta.dirname, 'topics');
  const files = Object.fromEntries(fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => [`./topics/${f}`, fs.readFileSync(path.join(dir, f), 'utf8')]));
  const glossary = fs.readFileSync(path.join(import.meta.dirname, 'glossary.md'), 'utf8');

  it('every file has well-formed markers', () => {
    for (const [f, t] of Object.entries({ ...files, glossary })) expect(markerProblems(t), f).toEqual([]);
  });

  it('the home build has no topic that is only about the clean edition, and none of its passages', () => {
    const clean = Object.entries(files).filter(([, t]) => topicEdition(t) === 'clean').map(([f]) => f);
    expect(clean.map((f) => f.replace('./topics/', '')).sort()).toEqual(['claude-signin.md', 'consent.md', 'door.md', 'welcome.md']);
    const home = helpForEdition(files, glossary, 'home');
    for (const f of clean) expect(home.files[f]).toBeUndefined();
    for (const [f, t] of Object.entries(home.files)) expect(t, f).not.toMatch(/clean-only|home-only/);
    expect(home.glossary).not.toMatch(/clean-only|home-only/);
  });

  it('the clean build has all of them, and nothing of the home-only passages', () => {
    const clean = helpForEdition(files, glossary, 'clean');
    expect(Object.keys(clean.files)).toEqual(expect.arrayContaining(['./topics/welcome.md', './topics/claude-signin.md']));
    for (const [f, t] of Object.entries(clean.files)) expect(t, f).not.toMatch(/clean-only|home-only/);
  });
});

describe('the build plugin', () => {
  let dir = '';
  afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
  const make = (edition: 'home' | 'clean') => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-helped-'));
    fs.mkdirSync(path.join(dir, 'help/topics'), { recursive: true });
    for (const [f, t] of Object.entries(FILES)) fs.writeFileSync(path.join(dir, 'help', f.replace('./', '')), t);
    fs.writeFileSync(path.join(dir, 'help/glossary.md'), GLOSSARY);
    fs.writeFileSync(path.join(dir, 'help/topics/pics.md'), `${fm('pics', 'screenshots: home.png, phone-only.png, listed-only.png')}![a](shot:home.png)\n<!-- home-only -->\n![b](shot:phone-only.png)\n![c](shot:listed-only.png)\n<!-- /home-only -->\n`);
    fs.mkdirSync(path.join(dir, 'shots'));
    for (const n of ['home.png', 'phone-only.png', 'listed-only.png']) fs.writeFileSync(path.join(dir, 'shots', n), 'png');
    return helpShots({ help: path.join(dir, 'help'), shots: path.join(dir, 'shots') }, edition) as unknown as {
      resolveId(id: string, importer?: string): string | null; load(id: string): string | null;
    };
  };

  it('virtual:help-texts holds the edition\'s topics and glossary, and the pictures only a left-out part uses are not shipped', () => {
    const clean = make('clean');
    const texts = clean.load(clean.resolveId('virtual:help-texts')!)!;
    expect(texts).toContain('files.md');
    expect(texts).not.toContain('phone.md');
    expect(texts).not.toContain('assistant app');
    const shots = clean.load(clean.resolveId('virtual:help-shots')!)!;
    expect(shots).toContain('home.png');
    expect(shots).not.toContain('phone-only.png');
    // Listed in the front matter's screenshots: too, but shown only in a home-only passage: not shipped either.
    expect(shots).not.toContain('listed-only.png');
    fs.rmSync(dir, { recursive: true, force: true });
    const home = make('home');
    expect(home.load(home.resolveId('virtual:help-texts')!)!).toContain('phone.md');
    expect(home.load(home.resolveId('virtual:help-shots')!)!).toContain('phone-only.png');
  });

  it('the clean build points an import of a home-only module at an empty stand-in; the home build leaves it alone', () => {
    const clean = make('clean');
    const importer = path.join(dir, 'win/views.tsx');
    const stub = clean.resolveId('./control/BoxColumn', importer);
    expect(stub).toBeTruthy();
    expect(clean.load(stub!)).toContain('export default function HomeOnly');
    expect(clean.resolveId('../homeFeatures/clients/ClientServers', importer)).toBe(stub);
    expect(clean.resolveId('./parts/Notepad', importer)).toBeNull();
    // The Android tools, the OpenClaw column and Settings › Other boxes ship in both editions, behind their switches.
    expect(clean.resolveId('./parts/PhoneView', importer)).toBeNull();
    expect(clean.resolveId('./control/OpenClawColumn', importer)).toBeNull();
    expect(clean.resolveId('react', importer)).toBeNull();
    const home = make('home');
    expect(home.resolveId('./control/BoxColumn', path.join(dir, 'win/views.tsx'))).toBeNull();
  });
});

describe('the clean edition\'s own pictures', () => {
  let dir = '';
  afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
  it('the clean build takes shots/clean/<name> when it is there; the home build never does', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-cleanshots-'));
    fs.mkdirSync(path.join(dir, 'help/topics'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'help/topics/pics.md'), `${fm('pics', 'screenshots: both.png, own.png')}![a](shot:both.png)\n![b](shot:own.png)\n`);
    fs.mkdirSync(path.join(dir, 'shots/clean'), { recursive: true });
    for (const n of ['both.png', 'own.png']) fs.writeFileSync(path.join(dir, 'shots', n), 'png');
    fs.writeFileSync(path.join(dir, 'shots/clean/own.png'), 'png');
    const load = (edition: 'home' | 'clean') => {
      const p = helpShots({ help: path.join(dir, 'help'), shots: path.join(dir, 'shots') }, edition) as unknown as { resolveId(id: string): string | null; load(id: string): string | null };
      return p.load(p.resolveId('virtual:help-shots')!)!;
    };
    const clean = load('clean');
    expect(clean).toContain(JSON.stringify(`${path.join(dir, 'shots/clean/own.png')}?url`));
    expect(clean).toContain(JSON.stringify(`${path.join(dir, 'shots/both.png')}?url`));
    const home = load('home');
    expect(home).toContain(JSON.stringify(`${path.join(dir, 'shots/own.png')}?url`));
    expect(home).not.toContain('shots/clean/');
    expect(shotFile(path.join(dir, 'shots'), 'both.png', 'clean')).toBe(path.join(dir, 'shots/both.png'));
  });
});

describe('pictures the clean edition leaves out', () => {
  it('drops a hidden picture and its now-empty line, keeps the others and the text around them', () => {
    const text = 'Step 1.\n   ![a](shot:mine.png)\n   ![b](shot:fine.png)\nInline ![c](shot:mine.png) text.\n';
    expect(dropHiddenShots(text, new Set(['mine.png']))).toBe('Step 1.\n   ![b](shot:fine.png)\nInline  text.\n');
  });
});

