import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EXTRA_DIR, NOTICES_FILE, REVIEWED_FILE, STANDARD_DIR, TOPIC_FILE,
  authorName, check, copyrightLines, gather, licenceInText, licenceOf, render, renderText, renderTopic, resolveIn, thirdPartyLines, verdictOf,
  type Part, type Review,
  FONTS_DIR, fitsServer, licenceOfFiles,
} from '../../scripts/notices.ts';

// The third-party notices generator and checker (scripts/notices.ts). Every package, name and licence file here is made
// up, in a throwaway repo under the test's own temp folder.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cwnotices-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const MIT_TEXT = [
  'MIT License', '', 'Copyright (c) 2020 Alice Example', '',
  'Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated',
  'documentation files (the "Software"), to deal in the Software without restriction.', '',
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.', '',
].join('\n');
const STD_MIT = 'MIT License\n\nPermission is hereby granted, free of charge, STANDARD BODY.\n';

const write = (root: string, rel: string, text: string) => {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const readJson = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));

let n = 0;
/** A fresh fixture repo: workspaces server and web, with 4 runtime packages, a dev-only one and an optional one not installed. */
function newRepo(): string {
  const root = path.join(tmp, `repo${n++}`);
  fs.mkdirSync(root, { recursive: true });
  const lock = {
    name: 'fixture', lockfileVersion: 3, requires: true,
    packages: {
      '': { name: 'fixture', workspaces: ['server', 'web'] },
      server: { name: 'server', dependencies: { srvdep: '^1.0.0' }, optionalDependencies: { optmissing: '^1.0.0' }, devDependencies: { devonly: '^1.0.0' } },
      web: { name: 'web', dependencies: { webdep: '^1.0.0', dup: '^2.0.0' } },
      'node_modules/server': { resolved: 'server', link: true },
      'node_modules/web': { resolved: 'web', link: true },
      'node_modules/srvdep': { version: '1.0.0', dependencies: { dup: '^1.0.0' } },
      'node_modules/srvdep/node_modules/dup': { version: '1.0.0' },
      'node_modules/dup': { version: '2.0.0' },
      'node_modules/webdep': { version: '1.0.0' },
      'node_modules/devonly': { version: '1.0.0', dev: true },
      'node_modules/optmissing': { version: '1.0.0', optional: true },
    },
  };
  write(root, 'package-lock.json', JSON.stringify(lock, null, 2));
  const pkg = (dir: string, name: string, version: string, extra: Record<string, unknown>) =>
    write(root, `${dir}/package.json`, JSON.stringify({ name, version, ...extra }));
  pkg('node_modules/srvdep', 'srvdep', '1.0.0', { license: 'MIT', homepage: 'https://srvdep.example.org' });
  write(root, 'node_modules/srvdep/LICENSE', MIT_TEXT);
  // Same name at another version, installed under srvdep, with a licence named but no licence file.
  pkg('node_modules/srvdep/node_modules/dup', 'dup', '1.0.0', { license: 'MIT', author: 'Bob Builder <bob@example.org> (https://bob.example.org)' });
  // No license field at all, but the MIT text in its LICENSE file.
  pkg('node_modules/dup', 'dup', '2.0.0', {});
  write(root, 'node_modules/dup/LICENSE.md', MIT_TEXT);
  pkg('node_modules/webdep', 'webdep', '1.0.0', { license: 'MIT' });
  write(root, 'node_modules/webdep/LICENSE', 'MIT License\n\nCopyright (c) 2021 Carol Example\n\nWebdep body text.\n');
  pkg('node_modules/devonly', 'devonly', '1.0.0', { license: 'GPL-3.0-only' });
  write(root, 'notices/licences/MIT.txt', STD_MIT);
  return root;
}

/** Add an installed runtime package that the `web` workspace depends on. */
function addWebPackage(root: string, name: string, pj: Record<string, unknown>, licenceText: string | null = `Licence of ${name}\n`) {
  const lockFile = path.join(root, 'package-lock.json');
  const lock = readJson(lockFile);
  lock.packages.web.dependencies[name] = '^1.0.0';
  lock.packages[`node_modules/${name}`] = { version: '1.0.0' };
  fs.writeFileSync(lockFile, JSON.stringify(lock, null, 2));
  write(root, `node_modules/${name}/package.json`, JSON.stringify({ name, version: '1.0.0', ...pj }));
  if (licenceText !== null) write(root, `node_modules/${name}/LICENSE`, licenceText);
}

const part = (over: Partial<Part>): Part => ({ name: 'p', version: '1.0.0', licence: 'MIT', usedBy: ['server'], homepage: '', copyright: [], files: [], from: 'npm', ...over });

describe('verdictOf', () => {
  it.each([
    ['MIT', 'ok'],
    ['(MIT OR GPL-3.0-only)', 'ok'],
    ['(MIT AND GPL-3.0-only)', 'forbidden'],
    ['MPL-2.0', 'review'],
    ['(MPL-2.0 OR Apache-2.0)', 'ok'],
    ['LGPL-2.1-only', 'review'],
    ['AGPL-3.0', 'forbidden'],
    ['GPL-2.0-only WITH Font-exception-2.0', 'forbidden'],
    ['', 'forbidden'],
    ['UNLICENSED', 'forbidden'],
    ['SEE LICENSE IN x', 'forbidden'],
    ['MIT OR', 'forbidden'],
    ['Foo-1.0', 'review'],
  ])('%j is %s', (expr, want) => {
    expect(verdictOf(expr)).toBe(want);
  });

  it('more shapes: nesting, a stray paren, a trailing token, AND binding tighter than OR', () => {
    expect(verdictOf('MIT AND BSD-3-Clause')).toBe('ok');
    expect(verdictOf('(MIT')).toBe('forbidden');
    expect(verdictOf('MIT)')).toBe('forbidden');
    expect(verdictOf('MIT ISC')).toBe('forbidden');
    expect(verdictOf('GPL-3.0-only OR MIT AND MPL-2.0')).toBe('review');
    expect(verdictOf('Apache-2.0 WITH LLVM-exception')).toBe('ok');
  });
});

describe('licenceOf', () => {
  it('reads a string, a {type}, an old licenses list (ORed), and nothing', () => {
    expect(licenceOf({ license: ' MIT ' })).toBe('MIT');
    expect(licenceOf({ license: { type: 'ISC', url: 'x' } })).toBe('ISC');
    expect(licenceOf({ licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] })).toBe('(MIT OR Apache-2.0)');
    expect(licenceOf({ licenses: [{ type: 'MIT' }] })).toBe('MIT');
    expect(licenceOf({})).toBe('');
    expect(licenceOf({ license: 5 })).toBe('');
    expect(licenceOf({ licenses: [] })).toBe('');
  });
});

describe('copyrightLines', () => {
  it('keeps real holders, drops template and prose lines, and dedupes', () => {
    const text = [
      'Copyright (c) 2020 X', '  * (c) 2019 Y', '© Z', 'Copyright (c) 2020 X',
      'The above copyright notice and this permission notice shall be included in all copies.',
      'Copyright [yyyy] [name of copyright owner]',
      'Copyright notice: see below', 'copyright owner or entity authorized by the copyright owner',
    ].join('\n');
    expect(copyrightLines([text])).toEqual(['Copyright (c) 2020 X', '(c) 2019 Y', '© Z']);
  });

  it('dedupes across texts and drops lines over 200 characters', () => {
    expect(copyrightLines(['Copyright 2001 A', 'Copyright 2001 A\nCopyright 2002 B'])).toEqual(['Copyright 2001 A', 'Copyright 2002 B']);
    expect(copyrightLines([`Copyright ${'x'.repeat(250)}`])).toEqual([]);
  });
});

describe('authorName', () => {
  it('strips an email and a web address', () => {
    expect(authorName('Jane Doe <jane@example.org> (https://jane.example.org)')).toBe('Jane Doe');
    expect(authorName({ name: 'John  Roe <j@x.org>', url: 'https://x.org' })).toBe('John Roe');
    expect(authorName(undefined)).toBe('');
    expect(authorName(42)).toBe('');
  });
});

describe('licenceInText', () => {
  it('detects the MIT, ISC and Apache-2.0 wordings, and nothing else', () => {
    expect(licenceInText(MIT_TEXT)).toBe('MIT');
    expect(licenceInText('Permission to use, copy, modify, and/or distribute this software\nfor any purpose with or without fee is hereby granted, provided that')).toBe('ISC');
    expect(licenceInText('                                 Apache License\n                           Version 2.0, January 2004\n\nTERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION')).toBe('Apache-2.0');
    expect(licenceInText('Parts of this are under the Apache License, Version 2.0, January 2004')).toBe('');
    expect(licenceInText(`${MIT_TEXT}\nGNU GENERAL PUBLIC LICENSE`)).toBe('');
    expect(licenceInText('Apache Licensing notes, version 2')).toBe('');
    expect(licenceInText('Do what you like.')).toBe('');
    expect(licenceInText('')).toBe('');
  });
});

describe('resolveIn', () => {
  const e = {};
  it('walks up from a nested package to its parent, then the top', () => {
    const packages = { 'node_modules/a': e, 'node_modules/a/node_modules/b': e, 'node_modules/b': e, 'node_modules/c': e };
    expect(resolveIn(packages, 'node_modules/a', 'b')).toBe('node_modules/a/node_modules/b');
    expect(resolveIn(packages, 'node_modules/a', 'c')).toBe('node_modules/c');
    expect(resolveIn(packages, '', 'b')).toBe('node_modules/b');
    expect(resolveIn(packages, 'node_modules/a', 'zzz')).toBeNull();
  });

  it('walks up through several levels', () => {
    const packages = { 'node_modules/a': e, 'node_modules/a/node_modules/b': e, 'node_modules/a/node_modules/b/node_modules/c': e, 'node_modules/x': e, 'node_modules/a/node_modules/y': e };
    expect(resolveIn(packages, 'node_modules/a/node_modules/b', 'y')).toBe('node_modules/a/node_modules/y');
    expect(resolveIn(packages, 'node_modules/a/node_modules/b', 'x')).toBe('node_modules/x');
    expect(resolveIn(packages, 'node_modules/a/node_modules/b', 'c')).toBe('node_modules/a/node_modules/b/node_modules/c');
  });

  it('a workspace finds its own node_modules before the top one', () => {
    const packages = { 'server/node_modules/x': e, 'node_modules/x': e, 'node_modules/y': e };
    expect(resolveIn(packages, 'server', 'x')).toBe('server/node_modules/x');
    expect(resolveIn(packages, 'server', 'y')).toBe('node_modules/y');
    expect(resolveIn(packages, 'web', 'x')).toBe('node_modules/x');
  });
});

describe('gather on a fixture repo', () => {
  it('returns exactly the runtime packages, with where they ship, and no problems', () => {
    const g = gather(newRepo());
    expect(g.problems).toEqual([]);
    expect(g.parts.map((p) => [p.name, p.version, p.usedBy])).toEqual([
      ['dup', '1.0.0', ['server']],
      ['dup', '2.0.0', ['interface']],
      ['srvdep', '1.0.0', ['server']],
      ['webdep', '1.0.0', ['interface']],
    ]);
    expect(g.parts.every((p) => p.from === 'npm')).toBe(true);
    const srv = g.parts.find((p) => p.name === 'srvdep')!;
    expect(srv.homepage).toBe('https://srvdep.example.org');
    expect(srv.copyright).toEqual(['Copyright (c) 2020 Alice Example']);
    expect(srv.files.map((f) => f.name)).toEqual(['LICENSE']);
  });

  it('a package with a licence named and no licence file gets the standard text, with its author as holder', () => {
    const dup1 = gather(newRepo()).parts.find((p) => p.name === 'dup' && p.version === '1.0.0')!;
    expect(dup1.licence).toBe('MIT');
    expect(dup1.files).toHaveLength(1);
    expect(dup1.files[0].name).toContain('standard text');
    expect(dup1.files[0].text).toContain('STANDARD BODY');
    expect(dup1.copyright).toEqual(['Copyright (c) Bob Builder']);
  });

  it('a package with no license field but an MIT licence file gets the licence MIT', () => {
    const dup2 = gather(newRepo()).parts.find((p) => p.name === 'dup' && p.version === '2.0.0')!;
    expect(dup2.licence).toBe('MIT');
    expect(dup2.files[0].name).toBe('LICENSE.md');
  });

  it('a package with no licence file and no standard text for its licence is a problem', () => {
    const root = newRepo();
    addWebPackage(root, 'nofile', { license: 'ISC' }, null);
    expect(gather(root).problems.join('\n')).toMatch(/nofile@1\.0\.0: no licence file/);
  });

  it('a GPL package is a problem until a notices/reviewed.json entry clears it', () => {
    const root = newRepo();
    addWebPackage(root, 'gplpkg', { license: 'GPL-3.0-only' });
    const before = gather(root).problems;
    expect(before).toHaveLength(1);
    expect(before[0]).toMatch(/gplpkg@1\.0\.0: licence "GPL-3\.0-only" is not allowed/);

    const review: Review = { name: 'gplpkg', licence: 'GPL-3.0-only', reason: 'Run as a separate program, never linked into CodeWorks.', by: 'tester', on: '2026-10-30' };
    write(root, REVIEWED_FILE, JSON.stringify([review]));
    const after = gather(root);
    expect(after.problems).toEqual([]);
    expect(after.reviews).toEqual([review]);
  });

  it('a weak-copyleft package asks for a review in different words', () => {
    const root = newRepo();
    addWebPackage(root, 'mplpkg', { license: 'MPL-2.0' });
    expect(gather(root).problems.join('\n')).toMatch(/mplpkg@1\.0\.0: licence "MPL-2\.0" needs a review/);
  });

  it('a review with a short reason, or for a part not shipped, is a problem', () => {
    const root = newRepo();
    write(root, REVIEWED_FILE, JSON.stringify([
      { name: 'ghost', licence: 'MPL-2.0', reason: 'It was reviewed long ago and is fine to ship.', by: 'tester', on: '2026-10-30' },
      { name: 'srvdep', licence: 'MIT', reason: 'too short', by: 'tester', on: '2026-10-30' },
    ]));
    const problems = gather(root).problems;
    expect(problems.some((p) => /ghost \(MPL-2\.0\) is no longer shipped with that licence/.test(p))).toBe(true);
    expect(problems.some((p) => p.startsWith(`${REVIEWED_FILE}: each entry needs name, licence, a reason`))).toBe(true);
  });

  it('a notices/reviewed.json that is not valid JSON is a problem', () => {
    const root = newRepo();
    write(root, REVIEWED_FILE, '{nope');
    expect(gather(root).problems.some((p) => p.startsWith(`${REVIEWED_FILE}:`))).toBe(true);
  });

  it('a notices/extra entry with files is included, from "extra"', () => {
    const root = newRepo();
    write(root, `${EXTRA_DIR}/x-LICENSE.txt`, 'Font licence text.\r\n');
    write(root, `${EXTRA_DIR}/x.json`, JSON.stringify({ name: 'xfont', version: '3.0', licence: 'OFL-1.1', usedBy: 'drawing fonts', homepage: 'https://x.example.org', copyright: ['Copyright (c) 2001 Extra Holder'], files: ['x-LICENSE.txt'] }));
    const g = gather(root);
    expect(g.problems).toEqual([]);
    const x = g.parts.find((p) => p.name === 'xfont')!;
    expect(x.from).toBe('extra');
    expect(x.usedBy).toEqual(['drawing fonts']);
    expect(x.files).toEqual([{ name: 'x-LICENSE.txt', text: 'Font licence text.' }]);
    expect(x.copyright).toEqual(['Copyright (c) 2001 Extra Holder']);
  });

  it('an extra entry may be a list', () => {
    const root = newRepo();
    write(root, `${EXTRA_DIR}/a-LICENSE.txt`, 'A text.');
    write(root, `${EXTRA_DIR}/list.json`, JSON.stringify([
      { name: 'e1', version: '1', licence: 'MIT', usedBy: 'u', copyright: [], files: ['a-LICENSE.txt'] },
      { name: 'e2', version: '2', licence: 'MIT', usedBy: 'u', copyright: [], files: ['a-LICENSE.txt'] },
    ]));
    const g = gather(root);
    expect(g.problems).toEqual([]);
    expect(g.parts.filter((p) => p.from === 'extra').map((p) => p.name)).toEqual(['e1', 'e2']);
  });

  it('an extra whose file path escapes the folder is a problem', () => {
    const root = newRepo();
    write(root, 'x', 'outside text');
    write(root, `${EXTRA_DIR}/x.json`, JSON.stringify({ name: 'xfont', version: '1', licence: 'MIT', usedBy: 'u', copyright: [], files: ['../x'] }));
    const g = gather(root);
    expect(g.problems.some((p) => /xfont: the file \.\.\/x is outside notices\/extra\//.test(p))).toBe(true);
    expect(g.parts.find((p) => p.name === 'xfont')?.files.map((f) => f.text) ?? []).not.toContain('outside text');
  });

  it('an invalid extra is a problem (bad entry, unreadable file, bad JSON)', () => {
    const root = newRepo();
    write(root, `${EXTRA_DIR}/bad.json`, JSON.stringify({ name: 'bad' }));
    write(root, `${EXTRA_DIR}/junk.json`, '{not json');
    write(root, `${EXTRA_DIR}/gone.json`, JSON.stringify({ name: 'gone', version: '1', licence: 'MIT', usedBy: 'u', copyright: [], files: ['missing.txt'] }));
    const problems = gather(root).problems;
    expect(problems.some((p) => p.startsWith(`${EXTRA_DIR}/bad.json: an entry needs name, version, licence, usedBy`))).toBe(true);
    expect(problems.some((p) => p.startsWith(`${EXTRA_DIR}/junk.json: not valid JSON`))).toBe(true);
    expect(problems.some((p) => /gone: the file missing\.txt can't be read/.test(p))).toBe(true);
  });

  it('a lock entry that is not dev-only but no workspace reaches is the cross-check problem', () => {
    const root = newRepo();
    const lockFile = path.join(root, 'package-lock.json');
    const lock = readJson(lockFile);
    lock.packages['node_modules/orphan'] = { version: '1.0.0' };
    fs.writeFileSync(lockFile, JSON.stringify(lock));
    write(root, 'node_modules/orphan/package.json', JSON.stringify({ name: 'orphan', version: '1.0.0', license: 'MIT' }));
    const g = gather(root);
    expect(g.problems).toEqual([expect.stringMatching(/node_modules\/orphan is a runtime package but no workspace reaches it/)]);
    expect(g.parts.some((p) => p.name === 'orphan')).toBe(false);
  });

  it('a shipped package the lock marks dev-only is a problem', () => {
    const root = newRepo();
    const lockFile = path.join(root, 'package-lock.json');
    const lock = readJson(lockFile);
    lock.packages['node_modules/webdep'].dev = true;
    fs.writeFileSync(lockFile, JSON.stringify(lock));
    expect(gather(root).problems.join('\n')).toMatch(/node_modules\/webdep is marked dev-only but a workspace's runtime packages reach it/);
  });

  it('a build helper (vite) the interface build carries is a part, used in "interface (build helpers)"', () => {
    const root = newRepo();
    const lockFile = path.join(root, 'package-lock.json');
    const lock = readJson(lockFile);
    lock.packages['node_modules/vite'] = { version: '9.0.0', dev: true };
    fs.writeFileSync(lockFile, JSON.stringify(lock));
    write(root, 'node_modules/vite/package.json', JSON.stringify({ name: 'vite', version: '9.0.0', license: 'MIT' }));
    write(root, 'node_modules/vite/LICENSE.md', 'MIT License\n\nCopyright (c) 2019 Vite Authors\n');
    const g = gather(root);
    expect(g.problems).toEqual([]);
    expect(g.parts.find((p) => p.name === 'vite')?.usedBy).toEqual(['interface (build helpers)']);
  });

  it('throws when node_modules is missing', () => {
    const root = newRepo();
    fs.rmSync(path.join(root, 'node_modules'), { recursive: true });
    expect(() => gather(root)).toThrow(/node_modules is missing/);
  });
});

describe('renderText', () => {
  it('writes identical licence texts once, then points back at the first', () => {
    const files = [{ name: 'LICENSE', text: 'The same licence body.' }];
    const text = renderText([
      part({ name: 'alpha', version: '1.0.0', files, copyright: ['Copyright (c) 2020 A'] }),
      part({ name: 'beta', version: '2.0.0', files, copyright: ['Copyright (c) 2021 B'] }),
      part({ name: 'gamma', version: '3.0.0', files: [{ name: 'LICENSE', text: 'A different body.' }] }),
    ]);
    expect(text.match(/The same licence body\./g)).toHaveLength(1);
    expect(text).toContain('(The same text as for alpha 1.0.0, above.)');
    expect(text).toContain('A different body.');
    expect(text).toContain('3 parts.');
    expect(text).toContain('Copyright (c) 2021 B');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('names the licence ("none given" when empty), where it ships and the home page', () => {
    const text = renderText([part({ name: 'q', licence: '', usedBy: ['server', 'interface'], homepage: 'https://q.example.org' })]);
    expect(text).toContain('q 1.0.0\nLicence: none given\nShipped in: server, interface\nHome page: https://q.example.org');
  });
});

describe('renderTopic', () => {
  const parts = [
    part({ name: 'alpha', version: '1.0.0', licence: 'MIT', usedBy: ['server'], copyright: ['Copyright (c) 2020 Zed Holder'] }),
    part({ name: 'beta|pipe', version: '2.0.0', licence: 'MPL-2.0', usedBy: ['interface'], copyright: ['Copyright (c) 2021 Yara Holder'] }),
  ];
  const reviews: Review[] = [
    { name: 'beta|pipe', licence: 'MPL-2.0', reason: 'Used unmodified, as a library.', by: 'tester', on: '2026-10-30' },
    { name: 'gone', licence: 'MPL-2.0', reason: 'Not shipped any more.', by: 'tester', on: '2026-10-30' },
  ];

  it('has the front matter, a row per part, the reviewed table and the notices link, and no holder names', () => {
    const t = renderTopic(parts, '2026-10-30', reviews);
    expect(t.startsWith('---\nid: notices\n')).toBe(true);
    expect(t).toContain('\nstamp: 2026-10-30\n');
    expect(t).toContain('| alpha | 1.0.0 | MIT | server |');
    expect(t).toContain('| beta/pipe | 2.0.0 | MPL-2.0 | interface |');
    expect(t).not.toMatch(/Zed Holder|Yara Holder/);
    expect(t).toContain('| Part | Licence | Why it is fine |');
    expect(t).toContain('| beta/pipe | MPL-2.0 | Used unmodified, as a library. |');
    expect(t).not.toContain('Not shipped any more.');
    expect(t).toContain('(/third-party-notices.txt)');
    expect(t).toContain('2 parts');
  });

  it('says none were reviewed when there are no reviews, and counts licences', () => {
    const t = renderTopic(parts, '');
    expect(t).toContain('None: every part has a permissive licence.');
    expect(t).toContain('| MIT | 1 |');
    expect(t).toContain('| MPL-2.0 | 1 |');
  });

  it('renders an empty stamp as "stamp:"', () => {
    const t = renderTopic(parts, '');
    expect(t).toMatch(/^stamp:$/m);
    expect(t).not.toMatch(/^stamp: /m);
  });
});

/** Write the generated files into the fixture the way `npm run notices` does. */
function writeGenerated(root: string) {
  const r = render(root);
  write(root, NOTICES_FILE, r.text);
  write(root, TOPIC_FILE, r.topic);
  return r;
}

describe('check', () => {
  it('is empty on the fixture once both generated files are written', () => {
    const root = newRepo();
    const before = check(root);
    expect(before).toHaveLength(2);
    expect(before[0]).toMatch(new RegExp(`^${NOTICES_FILE} is out of date`));
    expect(before[1]).toMatch(new RegExp(`^${TOPIC_FILE} is out of date`));
    writeGenerated(root);
    expect(check(root)).toEqual([]);
  });

  it('keeps a stamp the topic already has', () => {
    const root = newRepo();
    writeGenerated(root);
    const f = path.join(root, TOPIC_FILE);
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^stamp:$/m, 'stamp: abc123'));
    expect(check(root)).toEqual([]);
  });

  it('reports the notices out of date after a new runtime package is added', () => {
    const root = newRepo();
    writeGenerated(root);
    addWebPackage(root, 'newcomer', { license: 'MIT' });
    const out = check(root);
    expect(out.some((p) => p.startsWith(`${NOTICES_FILE} is out of date`))).toBe(true);
    expect(out.some((p) => p.startsWith(`${TOPIC_FILE} is out of date`))).toBe(true);
    writeGenerated(root);
    expect(check(root)).toEqual([]);
  });

  it('reports a licence problem even when both files are current', () => {
    const root = newRepo();
    addWebPackage(root, 'gplpkg', { license: 'GPL-3.0-only' });
    writeGenerated(root);
    const out = check(root);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/gplpkg@1\.0\.0: licence "GPL-3\.0-only" is not allowed/);
  });
});

describe('thirdPartyLines', () => {
  it("has an npm part's copyright and licence-text lines, and not the lines only an extra part has", () => {
    const root = newRepo();
    write(root, `${EXTRA_DIR}/x-LICENSE.txt`, 'Extra-only licence line.');
    write(root, `${EXTRA_DIR}/x.json`, JSON.stringify({ name: 'xfont', version: '3.0', licence: 'OFL-1.1', usedBy: 'drawing fonts', homepage: 'https://x.example.org', copyright: ['Copyright (c) 2001 Extra Holder'], files: ['x-LICENSE.txt'] }));
    const lines = thirdPartyLines(root);
    expect(lines.has('Copyright (c) 2020 Alice Example')).toBe(true);
    expect(lines.has('Copyright (c) 2021 Carol Example')).toBe(true);
    expect(lines.has('THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.')).toBe(true);
    expect(lines.has('Webdep body text.')).toBe(true);
    expect(lines.has('srvdep 1.0.0')).toBe(true);
    expect(lines.has('Home page: https://srvdep.example.org')).toBe(true);
    expect(lines.has('Copyright (c) 2001 Extra Holder')).toBe(false);
    expect(lines.has('Extra-only licence line.')).toBe(false);
    expect(lines.has('xfont 3.0')).toBe(false);
    expect([...lines].every((l) => l === l.trim() && l !== '')).toBe(true);
  });

  it('throws when the packages cannot be read', () => {
    expect(() => thirdPartyLines(path.join(tmp, 'does-not-exist'))).toThrow();
  });

  it('uses the standard-text folder constant the generator reads', () => {
    expect(STANDARD_DIR).toBe('notices/licences');
  });
});

describe('what the review of the walk asked for', () => {
  /** Change the fixture's lock. */
  const editLock = (root: string, fn: (pk: Record<string, Record<string, unknown>>) => void) => {
    const f = path.join(root, 'package-lock.json');
    const lock = readJson(f);
    fn(lock.packages);
    fs.writeFileSync(f, JSON.stringify(lock, null, 2));
  };

  it('a required package that is not installed is a problem, not a silent gap', () => {
    const root = newRepo();
    fs.rmSync(path.join(root, 'node_modules/webdep'), { recursive: true });
    const g = gather(root);
    expect(g.parts.map((p) => p.name)).not.toContain('webdep');
    expect(g.problems.join('\n')).toMatch(/node_modules\/webdep ships but isn't installed/);
  });

  it('an installed version that differs from the lock is a problem', () => {
    const root = newRepo();
    editLock(root, (pk) => { pk['node_modules/webdep'].version = '1.0.1'; });
    expect(gather(root).problems.join('\n')).toMatch(/1\.0\.0 is installed but the lock says 1\.0\.1/);
  });

  it('a package for another platform never ships, whatever is installed here', () => {
    const root = newRepo();
    addWebPackage(root, 'fsevents', { license: 'MIT' });
    editLock(root, (pk) => { pk['node_modules/fsevents'].os = ['darwin']; pk['node_modules/fsevents'].optional = true; });
    const g = gather(root);
    expect(g.parts.map((p) => p.name)).not.toContain('fsevents');
    expect(g.problems).toEqual([]);
  });

  it('fitsServer reads os, cpu and libc lists, negations too', () => {
    expect(fitsServer({})).toBe(true);
    expect(fitsServer({ os: ['linux'], cpu: ['x64'], libc: ['glibc'] })).toBe(true);
    expect(fitsServer({ os: ['darwin'] })).toBe(false);
    expect(fitsServer({ cpu: ['arm64'] })).toBe(false);
    expect(fitsServer({ libc: ['musl'] })).toBe(false);
    expect(fitsServer({ os: ['!win32'] })).toBe(true);
    expect(fitsServer({ os: ['!linux'] })).toBe(false);
  });

  it('an optional peer only dev tools use does not ship', () => {
    const root = newRepo();
    addWebPackage(root, 'peerer', { license: 'MIT' });
    editLock(root, (pk) => {
      pk['node_modules/peerer'].peerDependencies = { devonly: '^1.0.0' };
      pk['node_modules/peerer'].peerDependenciesMeta = { devonly: { optional: true } };
    });
    const g = gather(root);
    expect(g.parts.map((p) => p.name)).not.toContain('devonly');
    expect(g.problems).toEqual([]);
  });

  it('a GPL file beside a NOTICE that mentions Apache is not taken for Apache', () => {
    const root = newRepo();
    addWebPackage(root, 'sneaky', {}, null);
    write(root, 'node_modules/sneaky/COPYING', 'GNU GENERAL PUBLIC LICENSE\nVersion 3\n');
    write(root, 'node_modules/sneaky/NOTICE', 'Parts are under the Apache License, Version 2.0.\n');
    const part = gather(root).parts.find((p) => p.name === 'sneaky')!;
    expect(part.licence).toBe('');
    expect(gather(root).problems.join('\n')).toMatch(/sneaky@1\.0\.0: licence "none given"/);
  });

  it('a text with other terms above the MIT body is not MIT', () => {
    expect(licenceInText(`Commons Clause License Condition v1.0\n\n${MIT_TEXT}`)).toBe('');
    expect(licenceInText(`Parts are AGPL-3.0.\n\n${MIT_TEXT}`)).toBe('');
    expect(licenceInText(`Parts are under the Mozilla Public License.\n\n${MIT_TEXT}`)).toBe('');
  });

  it('a terms file that was not read leaves the licence unknown (GPL-3.0.txt, a UTF-16 COPYING)', () => {
    for (const [file, body] of [['GPL-3.0.txt', 'GPL terms'], ['GPL-LICENSE.txt', 'GPL terms'], ['COPYING', 'a\0b\0']]) {
      const root = newRepo();
      addWebPackage(root, 'twofaced', {}, MIT_TEXT);
      write(root, `node_modules/twofaced/${file}`, body);
      expect(gather(root).parts.find((p) => p.name === 'twofaced')!.licence).toBe('');
    }
  });

  it('a build tool at another version than the lock is a problem', () => {
    const root = newRepo();
    write(root, 'node_modules/vite/package.json', JSON.stringify({ name: 'vite', version: '1.5.0', license: 'MIT' }));
    write(root, 'node_modules/vite/LICENSE', MIT_TEXT);
    editLock(root, (pk) => { pk.web.devDependencies = { vite: '^1.0.0' }; pk['node_modules/vite'] = { version: '1.0.0', dev: true }; });
    expect(gather(root).problems.join('\n')).toMatch(/1\.5\.0 is installed but the lock says 1\.0\.0/);
  });

  it('one licence file nobody can name leaves the licence unknown', () => {
    const files = [{ name: 'LICENSE', text: MIT_TEXT }, { name: 'LICENSE-2', text: 'Custom terms.' }];
    expect(licenceOfFiles(files)).toBe('');
    expect(licenceOfFiles([files[0]])).toBe('MIT');
    expect(licenceOfFiles([])).toBe('');
  });

  it('a code file named like a licence is not a licence', () => {
    const root = newRepo();
    write(root, 'node_modules/webdep/license-update.mjs', 'console.log(1)');
    const part = gather(root).parts.find((p) => p.name === 'webdep')!;
    expect(part.files.map((f) => f.name)).toEqual(['LICENSE']);
  });

  it('a licence file too big to carry is a problem', () => {
    const root = newRepo();
    write(root, 'node_modules/webdep/NOTICE', 'x'.repeat(256 * 1024 + 1));
    expect(gather(root).problems.join('\n')).toMatch(/too big to carry/);
  });

  it('a font folder with no entry in notices/extra is a problem', () => {
    const root = newRepo();
    write(root, `${FONTS_DIR}/Newfont/Newfont.woff2`, 'x');
    expect(gather(root).problems.join('\n')).toMatch(/Newfont: a font with no notice/);
    write(root, 'notices/extra/lic.txt', 'Some licence text.\n');
    write(root, 'notices/extra/f.json', JSON.stringify({ name: 'New Font (font)', version: '1', licence: 'OFL-1.1', usedBy: 'fonts', copyright: ['Copyright 2020 A'], files: ['lic.txt'] }));
    expect(gather(root).problems).toEqual([]);
  });

  it('our own standard licence text is never let stand, only the line about the package', () => {
    const root = newRepo();
    write(root, 'notices/licences/MIT.txt', `${STD_MIT}\nA line we added ourselves.`);
    const lines = thirdPartyLines(root);
    expect(lines.has('A line we added ourselves.')).toBe(false);
    expect([...lines].some((l) => l.startsWith('(The package has no licence file of its own') && l.includes('Bob Builder'))).toBe(true);
  });
});
