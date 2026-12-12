import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { REPO_ROOT } from '../config.js';
import { appsRoot } from './android/apps.js';
import { avdHome } from './android/emulator.js';
import { androidHome, TEST_PHONES_FILE } from './android/testPhones.js';
import { buildClaudeMd, createFileExclusive, readClaudeMd, saveClaudeMd, writeFileSafe, type Section } from './newProject.js';
import { owner, ownerPossessive } from '../lib/owner.js';
import { isClean, profile } from '../profile/index.js';

const run = promisify(execFile);

/**
 * New project › Android app. Apps go in the Android apps folder (Settings › androidRoot, normally
 * ~/projects), each its own git repo that the folder's own repo ignores. The Android instructions are written
 * once, in a CodeWorks-kept block of that folder's CLAUDE.md (Claude Code reads every parent folder's CLAUDE.md, so each
 * app gets them); each app's CLAUDE.md has only its own facts plus the every-folder sections.
 */

export const ANDROID_START = '<!-- codeworks:android-apps:start (CodeWorks keeps this section current; edit outside it) -->';
export const ANDROID_END = '<!-- codeworks:android-apps:end -->';
/** Any start or end marker, however its note reads (the owner may reword the note; the block is still ours). */
const START_ANY = /<!--\s*codeworks:android-apps:start\b[^>]*-->/g;
const END_ANY = /<!--\s*codeworks:android-apps:end\s*-->/g;

/**
 * The Android instructions text: templates/android-apps.md in this repo (the home edition's, with the owner's own setup),
 * or templates/android-apps.clean.md in the clean edition (scripts/pack-clean.sh ships only that one): the same starter
 * recipe with this server's folders filled in (fillTemplate) and no build command of the owner's. Unit tests point it
 * elsewhere.
 */
export const TEMPLATE_FILE = () => process.env.CODEWORKS_TEST_ANDROID_TEMPLATE
  || path.join(REPO_ROOT, 'templates', isClean() ? 'android-apps.clean.md' : 'android-apps.md');

/** The clean template's {{...}} words, filled with this server's folders and the owner's name. */
export function fillTemplate(t: string): string {
  const words: Record<string, string> = {
    SDK: process.env.CODEWORKS_ANDROID_SDK || path.join(profile().androidHome, 'sdk'), HOME: androidHome(), AVD: avdHome(), DROP: appsRoot(), TEST_PHONES: path.join(androidHome(), TEST_PHONES_FILE),
    OWNER: owner(), OWNER_S: ownerPossessive(),
  };
  return t.replace(/\{\{([A-Z_]+)\}\}/g, (m, k: string) => words[k] ?? m);
}
const MAX_TEMPLATE = 64 * 1024;

/** The template's text, or why it can't be used. */
export function readAndroidTemplate(file = TEMPLATE_FILE()): { text: string } | { why: string } {
  let t: string;
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile()) return { why: `The Android instructions (${file}) are not a plain file.` };
    if (st.size > MAX_TEMPLATE) return { why: `The Android instructions (${file}) are larger than ${MAX_TEMPLATE / 1024} KB.` };
    t = fs.readFileSync(file, 'utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return { why: code === 'ENOENT' ? `The Android instructions (${file}) are missing from CodeWorks.` : `The Android instructions (${file}) can't be read (${code ?? (e as Error).message}).` };
  }
  if (!t.trim()) return { why: `The Android instructions (${file}) are empty.` };
  if (t.match(START_ANY) || t.match(END_ANY)) return { why: `The Android instructions (${file}) contain CodeWorks' own markers; take them out.` };
  return { text: fillTemplate(t) };
}

/** The whole managed block, markers included (what the Android apps folder's CLAUDE.md gets). */
export function androidBlock(templateText: string): string {
  return `${ANDROID_START}\n${templateText.replace(/\r\n/g, '\n').trim()}\n${ANDROID_END}`;
}

/** Where the block is in a CLAUDE.md: none, one well-formed block, or broken markers (left alone). */
export function findBlock(md: string): { state: 'none' } | { state: 'one'; start: number; end: number } | { state: 'broken' } {
  const starts = [...md.matchAll(START_ANY)];
  const ends = [...md.matchAll(END_ANY)];
  if (!starts.length && !ends.length) return { state: 'none' };
  if (starts.length !== 1 || ends.length !== 1 || ends[0].index! < starts[0].index!) return { state: 'broken' };
  return { state: 'one', start: starts[0].index!, end: ends[0].index! + ends[0][0].length };
}

/** The CLAUDE.md with the block replaced in place, or appended after a blank line; null when its markers are broken. */
export function withBlock(md: string, block: string): string | null {
  const f = findBlock(md);
  if (f.state === 'broken') return null;
  if (f.state === 'one') return md.slice(0, f.start) + block + md.slice(f.end);
  const head = md.replace(/\s+$/, '');
  return head ? `${head}\n\n${block}\n` : `${block}\n`;
}

export type RootClaudeMd = 'missing' | 'current' | 'outdated' | 'none' | 'unusable';

/** What the Android apps folder's CLAUDE.md has: no file, the current block, an older block, no block, or can't be used. */
export function rootClaudeMdState(root: string, block: string): RootClaudeMd {
  const c = readClaudeMd(root);
  if (c.state === 'missing') return 'missing';
  if (c.state !== 'ok' || c.text === null) return 'unusable';
  const f = findBlock(c.text);
  if (f.state === 'broken') return 'unusable';
  if (f.state === 'none') return 'none';
  return c.text.slice(f.start, f.end) === block ? 'current' : 'outdated';
}

/* ---------------- what the owner types ---------------- */

/** Control characters, line/paragraph separators and the characters that change text direction. */
const BAD_NAME_CHARS = /[\p{Cc}\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

/** Why this app name (shown on the phone) can't be used, or null. */
export function appNameProblem(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return 'Give the app a name (what the phone shows under its icon)';
  const n = raw.trim();
  if ([...n].length > 50) return 'The app name can be at most 50 characters';
  if (BAD_NAME_CHARS.test(n)) return 'The app name has a control or text-direction character in it; type it plainly';
  return null;
}

export const PACKAGE_ID = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const RESERVED_PREFIXES = ['com.example.', 'android.', 'androidx.', 'com.android.', 'com.google.', 'java.'];

/**
 * Words a package id part can't be: the starter app's namespace is the package id, so each part is a name in Kotlin
 * (package com.owner.parts) and in the Java Android generates. Kotlin's hard keywords and Java's reserved words that
 * PACKAGE_ID would otherwise let through.
 */
const CODE_KEYWORDS = new Set([
  // Kotlin hard keywords
  'as', 'break', 'class', 'continue', 'do', 'else', 'false', 'for', 'fun', 'if', 'in', 'interface', 'is', 'null', 'object', 'package', 'return',
  'super', 'this', 'throw', 'true', 'try', 'typealias', 'typeof', 'val', 'var', 'when', 'while',
  // Java reserved words (and its literals)
  'abstract', 'assert', 'boolean', 'byte', 'case', 'catch', 'char', 'const', 'default', 'double', 'enum', 'extends', 'final', 'finally', 'float',
  'goto', 'implements', 'import', 'instanceof', 'int', 'long', 'native', 'new', 'private', 'protected', 'public', 'short', 'static', 'strictfp',
  'switch', 'synchronized', 'throws', 'transient', 'void', 'volatile',
]);

/** Why this package id (the applicationId) can't be used, or null. */
export function packageProblem(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return 'Give the app a package id, like com.yourname.appname';
  const p = raw.trim();
  if (p.length > 100) return 'The package id can be at most 100 characters';
  if (!PACKAGE_ID.test(p)) return 'The package id is two or more parts joined by dots, each starting with a lowercase letter, then lowercase letters, numbers or _ (like com.yourname.appname)';
  const reserved = RESERVED_PREFIXES.find((x) => p.startsWith(x));
  if (reserved) return `Package ids starting with ${reserved} belong to Android, Google or examples, and Google Play refuses them; use your own, like com.yourname.appname`;
  const word = p.split('.').find((s) => CODE_KEYWORDS.has(s));
  if (word) return `"${word}" can't be a part of the package id: Kotlin or Java keeps it as a keyword, so the app's code (which uses the package id) wouldn't build. Change that part, like ${p.split('.').map((s) => (s === word ? `${word}app` : s)).join('.')}`;
  return null;
}

/** The "Package id" an app's CLAUDE.md names (its "## This app" line), or null. */
export function packageOfClaudeMd(md: string): string | null {
  return /^\s*-\s*Package id:\s*([A-Za-z0-9_.]+)/m.exec(md)?.[1] ?? null;
}

/**
 * Why this package id is taken, or null: it already has builds in the drop folder (~/android/apps/<package>), or
 * another app in the Android apps folder names it in its CLAUDE.md. Only real folders there are looked in: a link (to
 * another project anywhere) is never followed, as the project scanner never follows one.
 */
export function packageInUse(pkg: string, androidRoot: string, drop = appsRoot()): string | null {
  const there = path.join(drop, pkg);
  let exists = true;
  try { fs.lstatSync(there); } catch (e) { exists = (e as NodeJS.ErrnoException).code !== 'ENOENT'; }
  if (exists) return `The package id ${pkg} already has builds in ${there}, so another app uses it. Every app needs its own package id; pick another.`;
  let names: string[] = [];
  try {
    names = fs.readdirSync(androidRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith('.')).map((e) => e.name).slice(0, 1000);
  } catch { /* can't list: nothing to compare */ }
  for (const n of names) {
    const c = readClaudeMd(path.join(androidRoot, n));
    if (c.state === 'ok' && c.text && packageOfClaudeMd(c.text) === pkg) return `The app in ${path.join(androidRoot, n)} already uses the package id ${pkg}. Every app needs its own; pick another.`;
  }
  return null;
}

/* ---------------- the new app's files ---------------- */

export interface AndroidApp { appName: string; package: string; dir: string; androidRoot: string }

/** The app's "## This app" section. */
export function thisAppSection(a: AndroidApp): string {
  return [
    '## This app',
    '',
    `- App name: ${a.appName}`,
    `- Package id: ${a.package} (permanent once the app is on Google Play)`,
    `- Folder: ${a.dir}`,
    `- Android instructions for every app here are in ${path.join(a.androidRoot, 'CLAUDE.md')}. Claude Code reads that automatically, because it's this folder's parent. Follow them; they include the Play minimum, ${isClean() ? 'building and filing each build in the drop folder' : 'building with cw-android-build'}, testing and signing.`,
  ].join('\n') + '\n';
}

/** An app's CLAUDE.md: the title, the required sections, "## This app", the ticked sections, then the owner's notes. */
export function buildAppClaudeMd(name: string, chosen: Section[], notes: string, a: AndroidApp): string {
  const own: Section = { id: 'this-app', title: 'This app', text: thisAppSection(a), required: false };
  return buildClaudeMd(name, [...chosen.filter((s) => s.required), own, ...chosen.filter((s) => !s.required)], notes);
}

/** The app repo's .gitignore (Gradle and Android Studio output, signing files, builds, CodeWorks' own working files). */
export const APP_GITIGNORE = [
  '# Gradle and Android Studio',
  '.gradle/', 'build/', '*/build/', 'local.properties', '.idea/', '*.iml', '.kotlin/', 'captures/', '.externalNativeBuild/', '.cxx/',
  '', '# Signing: the release keystore and its passwords live outside the repo (~/.config/<app>/)',
  '*.jks', '*.keystore', 'keystore.properties',
  '', `# Builds go to ${path.join(profile().androidHome, 'apps')}/<package>/${isClean() ? '' : ' through cw-android-build'}, never into git`,
  '*.apk', '*.aab',
  '', '# CodeWorks working files',
  '.codeworks/uploads/', '.codeworks/task-*.md', '.codeworks/board-history/', '.codeworks/ideas-history/', '.codeworks/plan/history/', '.codeworks/plan/backups/',
].join('\n') + '\n';

/* ---------------- the session ---------------- */

/** The interview's delivery question: the home edition's (one phone, a Play internal-testing release), and the clean edition's, about any owner's phones. */
const reachesPhone = () => (isClean() ? `how it gets onto ${ownerPossessive()} phones (for example a Play internal-testing release)` : 'how it reaches the phone (Play internal testing)');
/** How the instructions say a build is made: the home edition's build command, or the clean template's own steps. */
const buildWith = () => (isClean() ? 'build it as they describe (filing the build in the drop folder)' : 'build it with cw-android-build');

export function interviewIdea(a: AndroidApp): string {
  return `New Android app "${a.appName}" (package ${a.package}, folder ${a.dir}). Interview ${owner()} about what the app should do and who it is for, its screens, what it needs from the phone (permissions, background work, notifications), the oldest Android version it must run on, and ${reachesPhone()}. Then write the spec. After the plan is written and ${owner()} says go, set up the starter app exactly as the Android instructions in ${path.join(a.androidRoot, 'CLAUDE.md')} describe and ${buildWith()}.`;
}

export function setupPrompt(androidRoot: string): string {
  return `Set up the starter app exactly as the Android instructions in ${path.join(androidRoot, 'CLAUDE.md')} describe, ${buildWith()}, and tell me where to see it in CodeWorks.`;
}

/* ---------------- the Android apps folder ---------------- */

const MAX_GITIGNORE = 1024 * 1024;

/** Add "/<name>/" to the folder's .gitignore (made when missing). True when it changed; a string when it was left alone. */
function ignoreApp(root: string, name: string): boolean | string {
  const p = path.join(root, '.gitignore');
  const line = `/${name}/`;
  let st: fs.Stats | null = null;
  try { st = fs.lstatSync(p); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return `${p} can't be looked at (${(e as NodeJS.ErrnoException).code}), so it was left alone; add ${line} to it by hand.`; }
  if (!st) return createFileExclusive(p, `${line}\n`) || `${p} appeared while the app was being made, so it was left alone; add ${line} to it by hand.`;
  if (st.isSymbolicLink() || !st.isFile()) return `${p} is a link or not a plain file, so it was left alone; add ${line} to it by hand.`;
  if (st.size > MAX_GITIGNORE) return `${p} is larger than 1 MB, so it was left alone; add ${line} to it by hand.`;
  let t: string;
  try { t = fs.readFileSync(p, 'utf8'); } catch (e) { return `${p} can't be read (${(e as NodeJS.ErrnoException).code}), so it was left alone; add ${line} to it by hand.`; }
  if (t.split(/\r?\n/).some((l) => l.trim() === line)) return false;
  writeFileSafe(p, `${t}${t && !t.endsWith('\n') ? '\n' : ''}${line}\n`);
  return true;
}

/** Put the current block in the folder's CLAUDE.md (made when missing). True when it changed; a string when left alone. */
function putBlock(root: string, block: string, required: Section[]): boolean | string {
  const c = readClaudeMd(root);
  let next: string;
  if (c.state === 'missing') {
    next = buildClaudeMd(path.basename(root), required, '').replace(/\n$/, '') + `\n\n${block}\n`;
  } else if (c.state !== 'ok' || c.text === null) {
    return `${c.error ?? `${path.join(root, 'CLAUDE.md')} can't be used.`} The Android instructions were not written there.`;
  } else {
    const w = withBlock(c.text, block);
    if (w === null) return `${path.join(root, 'CLAUDE.md')} has broken CodeWorks Android markers (a start without its end, or more than one), so it was left alone. Fix the markers by hand and make another app, or ask the CodeWorks session.`;
    if (w === c.text) return false;
    next = w;
  }
  let r: ReturnType<typeof saveClaudeMd>;
  try { r = saveClaudeMd(root, next, c.hash); } catch (e) { return `${path.join(root, 'CLAUDE.md')} couldn't be written (${(e as Error).message}).`; }
  if ('conflict' in r) return `${path.join(root, 'CLAUDE.md')} changed while the app was being made, so it was left alone; make another app or ask the CodeWorks session to update it.`;
  return true;
}

/** Why a git command failed, in plain words. */
function gitWhy(e: unknown): string {
  const err = e as Error & { code?: unknown; stderr?: string };
  return err.code === 'ENOENT' ? 'git is not installed (or not on the PATH)' : (err.stderr?.trim() || err.message);
}

/**
 * The Android apps folder gets the app ignored in its .gitignore and the current instructions block in its CLAUDE.md.
 * If the folder is a git repo, only those two files are committed (anything else staged there stays staged and out of
 * the commit), and only when they had nothing uncommitted of the owner's before: a file with his own edits (changed,
 * staged or never committed) still gets CodeWorks' change, but it is left for him to commit with his, never swept
 * into CodeWorks' commit. Problems never fail the new app: they come back in warning, in plain words.
 */
export async function updateAndroidRoot(root: string, name: string, block: string, required: Section[]): Promise<{ commit: string | null; warning?: string }> {
  const warnings: string[] = [];
  const files = { '.gitignore': `the /${name}/ line`, 'CLAUDE.md': 'the Android instructions' } as const;
  let isRepo = false;
  try { fs.lstatSync(path.join(root, '.git')); isRepo = true; } catch { /* not a git repo: nothing to commit */ }
  // Looked at before anything is written, so CodeWorks' own change never counts as the owner's.
  const his = new Set<string>();
  let statusError: string | null = null;
  if (isRepo) {
    try {
      for (const f of Object.keys(files)) {
        const out = (await run('git', ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all', '--', f], { cwd: root })).stdout;
        if (out.trim()) his.add(f);
      }
    } catch (e) { statusError = gitWhy(e); }
  }
  const changed: string[] = [];
  for (const [file, step] of [['.gitignore', () => ignoreApp(root, name)], ['CLAUDE.md', () => putBlock(root, block, required)]] as const) {
    try {
      const r = step();
      if (r === true) changed.push(file);
      else if (typeof r === 'string') warnings.push(r);
    } catch (e) { warnings.push(`${path.join(root, file)} couldn't be updated (${(e as Error).message}).`); }
  }
  let commit: string | null = null;
  if (isRepo && statusError !== null && changed.length) {
    warnings.push(`The Android apps folder's git status failed, so ${changed.join(' and ')} there are changed but not committed: ${statusError}`.slice(0, 600));
  }
  const held = changed.filter((f) => his.has(f));
  for (const f of held) {
    warnings.push(`${path.join(root, f)} already had changes of yours that weren't committed, so ${files[f as keyof typeof files]} went in but CodeWorks didn't commit it (that would have committed your changes too); commit it with yours.`);
  }
  const mine = changed.filter((f) => !his.has(f));
  if (isRepo && statusError === null && mine.length) {
    let step = 'git add';
    try {
      await run('git', ['add', '--', ...mine], { cwd: root });
      step = 'git diff';
      const staged = await run('git', ['diff', '--cached', '--quiet', '--', ...mine], { cwd: root }).then(() => false, (e: { code?: unknown }) => { if (e.code === 1) return true; throw e; });
      if (staged) {
        step = 'git commit';
        await run('git', ['commit', '-q', '-m', `New Android app ${name}: its folder is its own repo; Android instructions`, '--', ...mine], { cwd: root });
        step = 'git rev-parse';
        commit = (await run('git', ['rev-parse', '--short', 'HEAD'], { cwd: root })).stdout.trim();
      }
    } catch (e) {
      warnings.push(`The Android apps folder's ${step} failed, so ${mine.join(' and ')} there are changed but not committed: ${gitWhy(e)}`.slice(0, 600));
    }
  }
  return { commit, ...(warnings.length ? { warning: warnings.join(' ') } : {}) };
}
