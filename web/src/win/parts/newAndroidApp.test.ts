import { describe, it, expect } from 'vitest';
import { owner } from '../../lib/owner';
import {
  packageProblem, appNameProblem, titleCase, thisAppSection, previewAndroidClaudeMd, rootClaudeMdNote, androidInterviewIdea, androidStartPrompt,
  androidUnavailable, NO_ANDROID,
  PACKAGE_RE, RESERVED_PACKAGE_PREFIXES,
} from './newAndroidApp';
import { androidBlocker, type Section, type MemoryDraft } from './NewProjectDialog';

const S: Section[] = [
  { id: 'style', title: 'Working style', text: '## Working style\n\n- Verify.\n', required: false },
  { id: 'rule', title: 'HARD RULE', text: '## HARD RULE\n\nNever.\n', required: true },
];

describe('New project › Android app: package ids (same rules as the server)', () => {
  it('reverse-domain ids with at least two parts pass', () => {
    for (const ok of ['com.yourname.partsapp', 'net.serverhost.startercheck', 'io.a', 'com.my_name.app2']) expect(packageProblem(ok)).toBe('');
  });
  it('says in plain words what is wrong', () => {
    expect(packageProblem('')).toMatch(/^Type a package id/);
    expect(packageProblem('Com.x.y')).toBe('Use lower-case letters only.');
    expect(packageProblem('partsapp')).toMatch(/at least two parts/);
    expect(packageProblem('com.my-app')).toMatch(/no spaces or dashes/);
    expect(packageProblem('com.my app')).toMatch(/no spaces or dashes/);
    expect(packageProblem('com..x')).toMatch(/no two dots in a row/);
    expect(packageProblem('com.x.')).toMatch(/no dot at the start or end/);
    expect(packageProblem('.com.x')).toMatch(/no dot at the start or end/);
    expect(packageProblem('com.x.2app')).toMatch(/must start with a letter/);
    expect(packageProblem('com._x')).toMatch(/must start with a letter/);
    expect(packageProblem(`com.${'a'.repeat(97)}`)).toMatch(/100 characters/);
    expect(packageProblem(`com.${'a'.repeat(96)}`)).toBe('');
  });
  it('refuses the reserved prefixes', () => {
    expect(packageProblem('com.example.parts')).toMatch(/only for samples/);
    for (const p of RESERVED_PACKAGE_PREFIXES) expect(packageProblem(`${p}parts`)).not.toBe('');
    expect(packageProblem('com.googlex.parts')).toBe(''); // a prefix, not a substring
    expect(packageProblem('androidx.compose')).toMatch(/^androidx belongs to/);
  });
  it('every id the problem check passes also passes the server regex', () => {
    for (const p of ['com.a.b', 'a.b', 'x1.y_2']) { expect(packageProblem(p)).toBe(''); expect(PACKAGE_RE.test(p)).toBe(true); }
  });
});

describe('New project › Android app: names and texts', () => {
  it('app names: 1-50 characters after trimming, no control or direction characters', () => {
    expect(appNameProblem('Parts App')).toBe('');
    expect(appNameProblem('  ')).toMatch(/Type the app name/);
    expect(appNameProblem('a'.repeat(51))).toMatch(/50 characters/);
    expect(appNameProblem(` ${'a'.repeat(50)} `)).toBe('');
    expect(appNameProblem('Parts\u202eApp')).toMatch(/invisible/);
    expect(appNameProblem('Parts\tApp')).toMatch(/invisible/);
    expect(appNameProblem('Parts\u2028App')).toMatch(/invisible/);
    expect(appNameProblem('\u{1F527}'.repeat(50))).toBe(''); // counted in characters, like the server
  });
  it('the app name a folder suggests', () => {
    expect(titleCase('parts-app')).toBe('Parts App');
    expect(titleCase('my_parts.app')).toBe('My Parts App');
    expect(titleCase('partsApp')).toBe('PartsApp');
    expect(titleCase('')).toBe('');
  });
  it('the CLAUDE.md order: title, required sections, This app, ticked sections, notes', () => {
    const app = thisAppSection({ appName: 'Parts', pkg: 'com.sam.parts', dir: '/srv/www/apphub/parts', root: '/srv/www/apphub' });
    expect(app).toBe([
      '## This app', '',
      '- App name: Parts',
      '- Package id: com.sam.parts (permanent once the app is on Google Play)',
      '- Folder: /srv/www/apphub/parts',
      "- Android instructions for every app here are in /srv/www/apphub/CLAUDE.md. Claude Code reads that automatically, because it's this folder's parent. Follow them; they include the Play minimum, building with cw-android-build, testing and signing.",
    ].join('\n'));
    const md = previewAndroidClaudeMd('parts', S, ['style'], ' Notes. ', app);
    expect(md.indexOf('# parts')).toBe(0);
    const at = (h: string) => md.indexOf(h);
    expect(at('## HARD RULE')).toBeLessThan(at('## This app'));
    expect(at('## This app')).toBeLessThan(at('## Working style'));
    expect(at('## Working style')).toBeLessThan(at('## Project notes'));
    expect(md.endsWith('## Project notes\n\nNotes.\n')).toBe(true);
    expect(previewAndroidClaudeMd('parts', S, [], '', app)).not.toContain('Working style');
    expect(thisAppSection({ appName: '', pkg: '', dir: '/r/x', root: '/r' })).toContain('- Package id: <package id>');
  });
  it('what happens to the Android folder CLAUDE.md, in words', () => {
    expect(rootClaudeMdNote('outdated', '/r')).toMatch(/will be updated to the current version/);
    expect(rootClaudeMdNote('unusable', '/r')).toMatch(/left alone/);
    // 'unusable' also covers a readable file whose CodeWorks markers are broken.
    expect(rootClaudeMdNote('unusable', '/r')).toMatch(/link, too large or unreadable, or its CodeWorks Android markers are missing, doubled or out of order/);
    expect(rootClaudeMdNote('missing', '/r')).toMatch(/will be made/);
    expect(rootClaudeMdNote('none', '/r')).toMatch(/added at its end/);
    expect(rootClaudeMdNote('current', '/r')).toMatch(/already has/);
  });
  it('the interview and the first message name the app and the instructions file', () => {
    const idea = androidInterviewIdea({ appName: ' Parts ', pkg: 'com.sam.parts', dir: '/r/parts', root: '/r' });
    expect(idea.startsWith(`New Android app "Parts" (package com.sam.parts, folder /r/parts). Interview ${owner()}`)).toBe(true);
    expect(idea.endsWith('set up the starter app exactly as the Android instructions in /r/CLAUDE.md describe and build it with cw-android-build.')).toBe(true);
    expect(idea).toContain('the oldest Android version it must run on, and how it reaches the phone (Play internal testing). Then write the spec.'); // the home edition's words
    expect(androidStartPrompt('/r')).toBe('Set up the starter app exactly as the Android instructions in /r/CLAUDE.md describe, build it with cw-android-build, and tell me where to see it in CodeWorks.');
  });
});

describe('New project › Android app: why Create is disabled', () => {
  const ok = { loaded: true, root: '/srv/www/apphub', name: 'parts', appName: 'Parts', pkg: 'com.sam.parts', memories: [] as MemoryDraft[] };
  it('in order: the folder, the name, the app name, the package id, then memory', () => {
    expect(androidBlocker(ok)).toBe('');
    expect(androidBlocker({ ...ok, loaded: false, root: null })).toBe('');
    expect(androidBlocker({ ...ok, root: null, why: '/srv/www/apphub does not exist.' })).toBe("Android apps can't be made right now: /srv/www/apphub does not exist.");
    expect(androidBlocker({ ...ok, name: '', appName: '', pkg: '' })).toBe('Type a folder name.');
    expect(androidBlocker({ ...ok, appName: ' ' })).toBe('Type the app name.');
    expect(androidBlocker({ ...ok, appName: 'a'.repeat(60) })).toBe('Fix the app name.');
    expect(androidBlocker({ ...ok, pkg: '' })).toBe('Type a package id.');
    expect(androidBlocker({ ...ok, pkg: 'com.example.parts' })).toBe('Fix the package id.');
    expect(androidBlocker({ ...ok, memories: [{ name: '', description: '', type: 'project', body: '' }] })).toBe('Memory entry 1 needs a title and text, or remove it.');
  });
});

describe('New project › Android app: why it is not offered', () => {
  it('a reason that sends the owner to Settings says the Settings window has no such field; others pass through', () => {
    expect(androidUnavailable('No Android apps folder is set in Settings.')).toBe("No Android apps folder is set in Settings. (The Settings window doesn't have the Android apps folder; ask the CodeWorks session to change it.)");
    expect(androidUnavailable('The Android apps folder /x is not a folder.')).toBe('The Android apps folder /x is not a folder.');
    expect(androidUnavailable(undefined)).toBe(NO_ANDROID);
    expect(androidBlocker({ loaded: true, root: null, why: 'No Android apps folder is set in Settings.', name: '', appName: '', pkg: '', memories: [] })).toMatch(/ask the CodeWorks session to change it\.\)$/);
  });
});

describe('package id parts that are code keywords', () => {
  it('refuses a Kotlin/Java keyword part like the server does, and keeps look-alikes', async () => {
    const { packageProblem } = await import('./newAndroidApp');
    expect(packageProblem('com.sam.fun')).toMatch(/"fun" can't be a part.*com\.sam\.funapp/);
    expect(packageProblem('com.is.app')).toMatch(/"is"/);
    expect(packageProblem('com.sam.funapp')).toBe('');
    expect(packageProblem('com.sam.inside')).toBe('');
  });
});
