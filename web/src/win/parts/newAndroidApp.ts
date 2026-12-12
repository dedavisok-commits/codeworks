/**
 * New project › Android app: the rules and texts the dialog shows before it asks the
 * server. They mirror server/src/services/androidProject.ts; the server's word is final.
 */
import type { Section } from './NewProjectDialog';
import { owner, ownerPossessive } from '../../lib/owner';
import { IS_CLEAN } from '../../profile';
import { withPointer } from './rulesPointer';

/** GET /api/projects/template › android. */
export interface AndroidInfo {
  /** The usable Android apps folder (realpath), or null with `why` in plain words. */
  root: string | null;
  why?: string;
  /** The managed block the root's CLAUDE.md will get, markers included. */
  template: string;
  rootClaudeMd: 'missing' | 'current' | 'outdated' | 'none' | 'unusable';
}

/** Why Android isn't offered when the server sent no `android` at all (an older server). */
export const NO_ANDROID = "This CodeWorks server doesn't offer Android apps yet.";

/**
 * Why Android isn't offered, as the dialog shows it. The server's reason may point at Settings, but the Settings window
 * has no Android apps folder field, so say how it can be changed instead of leaving advice he can't follow.
 */
export function androidUnavailable(why: string | undefined): string {
  const w = (why || NO_ANDROID).trim();
  return /\bSettings\b/.test(w) ? `${w} (The Settings window doesn't have the Android apps folder; ask the CodeWorks session to change it.)` : w;
}

export const PACKAGE_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
export const PACKAGE_MAX = 100;
/** Ids Google Play or the platform keep for themselves. */
export const RESERVED_PACKAGE_PREFIXES = ['com.example.', 'android.', 'androidx.', 'com.android.', 'com.google.', 'java.'];
export const APP_NAME_MAX = 50;
// Control characters, line/paragraph separators and the invisible ones that flip the text direction.
const BAD_NAME_CHARS = /[\p{Cc}\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

/** What is wrong with a package id, in plain words ('' when it is fine). */
export function packageProblem(raw: string): string {
  const p = raw.trim();
  if (!p) return 'Type a package id, e.g. com.yourname.appname.';
  if (p.length > PACKAGE_MAX) return `Keep it to ${PACKAGE_MAX} characters or fewer.`;
  if (/[A-Z]/.test(p)) return 'Use lower-case letters only.';
  if (!p.includes('.')) return 'It needs at least two parts with a dot between them, e.g. com.yourname.appname.';
  if (/[^a-z0-9_.]/.test(p)) return 'Only letters, numbers and underscores, with dots between the parts (no spaces or dashes).';
  if (/(^|\.)(\.|$)/.test(p)) return 'Every part between the dots needs at least one letter (no dot at the start or end, no two dots in a row).';
  if (!PACKAGE_RE.test(p)) return 'Every part must start with a letter, e.g. com.yourname.app2, not com.yourname.2app.';
  const reserved = RESERVED_PACKAGE_PREFIXES.find((x) => p.startsWith(x));
  if (reserved === 'com.example.') return 'com.example. is only for samples; Google Play refuses it. Use your own, e.g. com.yourname.appname.';
  if (reserved) return `${reserved.slice(0, -1)} belongs to Google, Android or Java; Google Play refuses it. Use your own, e.g. com.yourname.appname.`;
  const word = p.split('.').find((x) => CODE_KEYWORDS.has(x));
  if (word) return `"${word}" can't be a part: it's a word the app's code language keeps for itself, so the app wouldn't build. Change it, e.g. ${p.split('.').map((x) => (x === word ? `${word}app` : x)).join('.')}.`;
  return '';
}

/** Kotlin hard keywords and Java reserved words: a package id part can't be one (same list as the server's androidProject.ts). */
const CODE_KEYWORDS = new Set([
  'as', 'break', 'class', 'continue', 'do', 'else', 'false', 'for', 'fun', 'if', 'in', 'interface', 'is', 'null', 'object', 'package', 'return',
  'super', 'this', 'throw', 'true', 'try', 'typealias', 'typeof', 'val', 'var', 'when', 'while',
  'abstract', 'assert', 'boolean', 'byte', 'case', 'catch', 'char', 'const', 'default', 'double', 'enum', 'extends', 'final', 'finally', 'float',
  'goto', 'implements', 'import', 'instanceof', 'int', 'long', 'native', 'new', 'private', 'protected', 'public', 'short', 'static', 'strictfp',
  'switch', 'synchronized', 'throws', 'transient', 'void', 'volatile',
]);

/** What is wrong with the app name shown on the phone ('' when it is fine). */
export function appNameProblem(raw: string): string {
  const n = raw.trim();
  if (!n) return 'Type the app name shown on the phone.';
  if ([...n].length > APP_NAME_MAX) return `Keep it to ${APP_NAME_MAX} characters or fewer.`;
  if (BAD_NAME_CHARS.test(n)) return 'It has an invisible control character in it; retype it.';
  return '';
}

/** The app name a folder name suggests: "parts-app" → "Parts App". */
export function titleCase(folder: string): string {
  return folder.trim().split(/[-_.\s]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/** The app's own "## This app" section (server: androidProject.ts › thisAppSection). */
export function thisAppSection(x: { appName: string; pkg: string; dir: string; root: string }): string {
  return [
    '## This app',
    '',
    `- App name: ${x.appName.trim() || '<app name>'}`,
    `- Package id: ${x.pkg.trim() || '<package id>'} (permanent once the app is on Google Play)`,
    `- Folder: ${x.dir}`,
    `- Android instructions for every app here are in ${x.root}/CLAUDE.md. Claude Code reads that automatically, because it's this folder's parent. Follow them; they include the Play minimum, ${IS_CLEAN ? 'building and filing each build in the drop folder' : 'building with cw-android-build'}, testing and signing.`,
  ].join('\n');
}

/** The app's CLAUDE.md as the server writes it: title, the rules index's pointer block, required sections, This app, ticked sections, notes. */
export function previewAndroidClaudeMd(name: string, sections: Section[], optional: string[], notes: string, thisApp: string, pointer?: string | null): string {
  const parts = [
    `# ${name || '<name>'}`,
    ...sections.filter((s) => s.required).map((s) => s.text.trimEnd()),
    thisApp,
    ...sections.filter((s) => !s.required && optional.includes(s.id)).map((s) => s.text.trimEnd()),
  ];
  if (notes.trim()) parts.push(`## Project notes\n\n${notes.trim()}`);
  return withPointer(parts.join('\n\n') + '\n', pointer);
}

/** What happens to the Android folder's own CLAUDE.md, in words. */
export function rootClaudeMdNote(state: AndroidInfo['rootClaudeMd'] | undefined, root: string): string {
  switch (state) {
    case 'missing': return `${root}/CLAUDE.md doesn't exist yet: it will be made with these instructions.`;
    case 'none': return `${root}/CLAUDE.md doesn't have these instructions yet: they will be added at its end.`;
    case 'outdated': return `${root}/CLAUDE.md has an older copy: it will be updated to the current version.`;
    case 'unusable': return `${root}/CLAUDE.md can't be updated (it's a link, too large or unreadable, or its CodeWorks Android markers are missing, doubled or out of order), so it is left alone and the new app won't get these instructions until it's fixed.`;
    case 'current': return `${root}/CLAUDE.md already has the current version.`;
    default: return '';
  }
}

/**
 * The interview the session starts with (server: the Android interview idea). Used only to start the session again
 * when the app was made but its session didn't start.
 */
export function androidInterviewIdea(x: { appName: string; pkg: string; dir: string; root: string }): string {
  return `New Android app "${x.appName.trim()}" (package ${x.pkg.trim()}, folder ${x.dir}). Interview ${owner()} about what the app should do and who it is for, its screens, what it needs from the phone (permissions, background work, notifications), the oldest Android version it must run on, and ${reachesPhone()}. Then write the spec. After the plan is written and ${owner()} says go, set up the starter app exactly as the Android instructions in ${x.root}/CLAUDE.md describe and ${buildWith()}.`;
}

/** The interview's delivery question: the home edition's (one phone, a Play internal-testing release), and the clean edition's, about any owner's phones. */
const reachesPhone = () => (IS_CLEAN ? `how it gets onto ${ownerPossessive()} phones (for example a Play internal-testing release)` : 'how it reaches the phone (Play internal testing)');
/** How the instructions say a build is made (server: the same words): the home edition's build command, or the clean template's steps. */
const buildWith = () => (IS_CLEAN ? 'build it as they describe (filing the build in the drop folder)' : 'build it with cw-android-build');

/** The first message when there is no interview and the owner typed none (server: the same text). */
export const androidStartPrompt = (root: string) =>
  `Set up the starter app exactly as the Android instructions in ${root}/CLAUDE.md describe, ${buildWith()}, and tell me where to see it in CodeWorks.`;
