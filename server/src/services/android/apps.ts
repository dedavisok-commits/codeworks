import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { Ctx } from '../../ctx.js';
import type { ErrorRecord } from '../../lib/errorParse.js';
import { maskSecrets } from '../control/box.js';
import { errorInbox } from '../errorInbox.js';
import { adb, ANDROID_HOME, flatText, PACKAGE_RE, type AdbResult } from './adb.js';
import { profile } from '../../profile/index.js';

/**
 * Android tools round 2: apps and builds. Each Android project's own session builds and publishes
 * into the drop folder (~/android/apps/<package>/builds/<versionCode>-<UTC stamp>/ with build.json, the APK/AAB and
 * gradle.log; latest.json names the newest; play.json after a Play upload). CodeWorks only reads what they publish:
 * it never builds, signs, or reads signing files. Links are refused everywhere (every folder is lstat'ed, every file
 * opened with O_NOFOLLOW). On a phone it installs an APK from that folder, reads what the phone says about an app, and
 * launches or stops it; it never changes permissions or roles. Uninstall and Clear app data exist only for the phone
 * marked as the test phone (testPhones.ts; the routes check it live on every call) and only for apps someone
 * installed, never system apps. Generic: any app, any phone.
 */

export function appsRoot(): string { return process.env.CODEWORKS_ANDROID_APPS || path.join(profile().androidHome, 'apps'); }
export function aapt2Path(): string { return process.env.CODEWORKS_AAPT2 || `${ANDROID_HOME}/build-tools/36.0.0/aapt2`; }

/** A build folder's name (`<versionCode>-<UTC yyyymmddThhmmss>`, kept loose: any plain name). */
export const BUILD_RE = /^\w[\w.-]{0,99}$/;
/** An artifact's file name inside its build folder. */
export const ARTIFACT_RE = /^\w[\w.+-]{0,199}\.(apk|aab)$/i;

const bad = (msg: string, statusCode = 400) => Object.assign(new Error(msg), { statusCode });

/* ---------------- reading the drop folder (no links, size caps) ---------------- */

function isDir(p: string): boolean { try { return fs.lstatSync(p).isDirectory(); } catch { return false; } }
function fileStat(p: string): fs.Stats | null { try { const st = fs.lstatSync(p); return st.isFile() ? st : null; } catch { return null; } }

type Read = { text: string; truncated: boolean } | { missing: true } | { error: string };
/** A regular file (never a link), at most `max` bytes; `tail` reads the last `max` bytes of a bigger one instead. */
function readFile(p: string, max: number, tail = false): Read {
  let fd: number;
  try { fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); }
  catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { missing: true } : { error: (e as NodeJS.ErrnoException).code === 'ELOOP' ? 'is a link (CodeWorks never follows links)' : 'cannot be read' }; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { error: 'is not a file' };
    if (st.size > max && !tail) return { error: `is larger than ${Math.round(max / 1024)} KB` };
    const n = Math.min(st.size, max);
    const buf = Buffer.alloc(n);
    let off = 0;
    while (off < n) { const k = fs.readSync(fd, buf, off, n - off, st.size - n + off); if (!k) break; off += k; }
    return { text: buf.subarray(0, off).toString('utf8'), truncated: st.size > n };
  } finally { fs.closeSync(fd); }
}

function readJson(p: string, max: number): { value: unknown } | { missing: true } | { error: string } {
  const r = readFile(p, max);
  if (!('text' in r)) return r;
  try { return { value: JSON.parse(r.text) }; } catch (e) { return { error: `is not valid JSON (${flatText((e as Error).message, 120)})` }; }
}

/* ---------------- build.json, play.json ---------------- */

export interface Artifact { file: string; kind: 'apk' | 'aab'; variant: string; bytes: number; missing?: boolean }
export interface BuildJson {
  package: string; versionCode: number | null; versionName: string; project: string; commit?: string; builtAt: string; ok: boolean;
  tasks: string[]; durationMs?: number; artifacts: Artifact[]; warnings: string[]; errors: string[];
}
/** One build in a list: build.json without the warning/error lines (their counts instead). broken: why build.json can't be read. */
export interface BuildSummary extends Omit<BuildJson, 'warnings' | 'errors'> { build: string; warningCount: number; errorCount: number; hasLog: boolean; broken?: string }
export interface Badging {
  package?: string; versionCode?: number; versionName?: string; minSdk?: number; targetSdk?: number; compileSdk?: number; label?: string;
  abis: string[]; permissions: string[]; debuggable: boolean;
}
export interface BuildDetail extends BuildJson { build: string; hasLog: boolean; broken?: string; badging: Array<{ file: string; badging?: Badging; error?: string }> }
export type PlayStatus = 'draft' | 'inProgress' | 'completed' | 'halted';
export interface Play { track?: string; versionCode?: number; status?: PlayStatus; userFraction?: number; releaseName?: string; updatedAt?: string }

const MAX_LINES = 200;
const str = (v: unknown, max: number) => (typeof v === 'string' ? flatText(v, max) : '');
const int = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : typeof v === 'string' && /^\d{1,15}$/.test(v) ? Number(v) : null);
/** A Gradle/compiler line from a project session: one line, masked (it is shown, sent to Claude as data, and stored). */
export const cleanLine = (s: string, max = 2000) => flatText(maskSecrets(s.length > 4096 ? s.slice(0, 4096) : s), max);
const lines = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, MAX_LINES).map((x) => cleanLine(x)).filter(Boolean) : []);

/** build.json as written by cw-android-publish, every field checked; artifacts sized from the real files in `dir`. */
export function cleanBuildJson(raw: unknown, pkg: string, dir: string): BuildJson {
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const artifacts: Artifact[] = [];
  for (const a of Array.isArray(o.artifacts) ? o.artifacts.slice(0, 20) : []) {
    const x = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
    if (typeof x.file !== 'string' || !ARTIFACT_RE.test(x.file)) continue;
    const kind = x.file.toLowerCase().endsWith('.aab') ? 'aab' : 'apk';
    const st = fileStat(path.join(dir, x.file));
    artifacts.push({ file: x.file, kind, variant: str(x.variant, 40) || 'unknown', bytes: st ? st.size : (int(x.bytes) ?? 0), ...(st ? {} : { missing: true }) });
  }
  const b: BuildJson = {
    package: pkg, versionCode: int(o.versionCode), versionName: str(o.versionName, 60), project: str(o.project, 300), builtAt: str(o.builtAt, 40),
    ok: o.ok === true, tasks: Array.isArray(o.tasks) ? o.tasks.filter((t): t is string => typeof t === 'string').slice(0, 50).map((t) => flatText(t, 120)) : [],
    artifacts, warnings: lines(o.warnings), errors: lines(o.errors),
  };
  const commit = str(o.commit, 80);
  if (commit) b.commit = commit;
  const d = int(o.durationMs);
  if (d !== null) b.durationMs = d;
  return b;
}

const PLAY_STATUS = new Set<PlayStatus>(['draft', 'inProgress', 'completed', 'halted']);
export function cleanPlay(raw: unknown): Play | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const p: Play = {};
  if (str(o.track, 40)) p.track = str(o.track, 40);
  if (int(o.versionCode) !== null) p.versionCode = int(o.versionCode)!;
  if (typeof o.status === 'string' && PLAY_STATUS.has(o.status as PlayStatus)) p.status = o.status as PlayStatus;
  if (typeof o.userFraction === 'number' && o.userFraction >= 0 && o.userFraction <= 1) p.userFraction = o.userFraction;
  if (str(o.releaseName, 120)) p.releaseName = str(o.releaseName, 120);
  if (str(o.updatedAt, 40)) p.updatedAt = str(o.updatedAt, 40);
  return p;
}

/** When a build was made: build.json's builtAt, else the UTC stamp in its folder name. */
function builtTime(name: string, builtAt: string): number {
  const t = Date.parse(builtAt);
  if (Number.isFinite(t)) return t;
  const m = /(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/.exec(name);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : 0;
}

const appDir = (pkg: string, root = appsRoot()) => path.join(root, pkg);
const buildDir = (pkg: string, build: string, root = appsRoot()) => path.join(root, pkg, 'builds', build);

/** One build folder → its build.json (cleaned) or why it can't be read (reported, never thrown). */
function readBuild(pkg: string, build: string, root: string): { json: BuildJson; hasLog: boolean; broken?: string } {
  const dir = buildDir(pkg, build, root);
  const r = readJson(path.join(dir, 'build.json'), 1024 * 1024);
  const hasLog = !!fileStat(path.join(dir, 'gradle.log'));
  if ('value' in r) return { json: cleanBuildJson(r.value, pkg, dir), hasLog };
  const empty = cleanBuildJson({ versionCode: /^(\d{1,15})-/.exec(build)?.[1] }, pkg, dir);
  return { json: empty, hasLog, broken: 'missing' in r ? 'build.json is missing' : `build.json ${r.error}` };
}

function summary(build: string, r: ReturnType<typeof readBuild>): BuildSummary {
  const { warnings, errors, ...rest } = r.json;
  return { build, ...rest, warningCount: warnings.length, errorCount: errors.length, hasLog: r.hasLog, ...(r.broken ? { broken: r.broken } : {}) };
}

/** The app folders in the drop folder (plain folders named like a package). */
export function appPackages(root = appsRoot()): string[] {
  if (!isDir(root)) return [];
  try { return fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && PACKAGE_RE.test(d.name)).map((d) => d.name).sort(); }
  catch { return []; }
}

/** An app's build folder names, newest first. */
function buildNames(pkg: string, root: string): Array<{ name: string; r: ReturnType<typeof readBuild> }> {
  const dir = path.join(appDir(pkg, root), 'builds');
  if (!isDir(appDir(pkg, root)) || !isDir(dir)) return [];
  let names: string[] = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && BUILD_RE.test(d.name)).map((d) => d.name); } catch { /* none */ }
  return names.map((name) => ({ name, r: readBuild(pkg, name, root) }))
    .sort((a, b) => builtTime(b.name, b.r.json.builtAt) - builtTime(a.name, a.r.json.builtAt) || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
}

/** latest.json's build when it names an existing build folder, else the newest build. */
function latestName(pkg: string, root: string, names: string[]): string | null {
  const r = readJson(path.join(appDir(pkg, root), 'latest.json'), 64 * 1024);
  const b = 'value' in r && r.value && typeof r.value === 'object' ? (r.value as { build?: unknown }).build : undefined;
  if (typeof b === 'string' && names.includes(b)) return b;
  return names[0] ?? null;
}

function readPlay(pkg: string, root: string): Play | null {
  const r = readJson(path.join(appDir(pkg, root), 'play.json'), 64 * 1024);
  return 'value' in r ? cleanPlay(r.value) : null;
}

export interface AppListItem { package: string; latest: BuildSummary | null; play: Play | null; builds: number }
export function listApps(root = appsRoot()): AppListItem[] {
  return appPackages(root).map((pkg) => {
    const builds = buildNames(pkg, root);
    const latest = latestName(pkg, root, builds.map((b) => b.name));
    const l = builds.find((b) => b.name === latest);
    return { package: pkg, latest: l ? summary(l.name, l.r) : null, play: readPlay(pkg, root), builds: builds.length };
  });
}

export interface AppDetail { package: string; builds: BuildSummary[]; latest: BuildDetail | null; play: Play | null }
export async function appDetail(pkg: string, root = appsRoot()): Promise<AppDetail> {
  if (!PACKAGE_RE.test(pkg)) throw bad('Bad package');
  if (!isDir(appDir(pkg, root))) throw bad('That app is not in the drop folder.', 404);
  const builds = buildNames(pkg, root);
  const name = latestName(pkg, root, builds.map((b) => b.name));
  const l = builds.find((b) => b.name === name);
  let latest: BuildDetail | null = null;
  if (l) {
    const dir = buildDir(pkg, l.name, root);
    const badging = await Promise.all(l.r.json.artifacts.filter((a) => a.kind === 'apk' && !a.missing).map(async (a) => {
      try { return { file: a.file, badging: await badgingOf(path.join(dir, a.file)) }; }
      catch (e) { return { file: a.file, error: flatText((e as Error).message, 300) }; }
    }));
    latest = { build: l.name, ...l.r.json, hasLog: l.r.hasLog, ...(l.r.broken ? { broken: l.r.broken } : {}), badging };
  }
  return { package: pkg, builds: builds.map((b) => summary(b.name, b.r)), latest, play: readPlay(pkg, root) };
}

export const MAX_LOG = 512 * 1024;
/** gradle.log's last 512 KB (from a line start when cut), masked line by line; null when there is none. */
export function buildLog(pkg: string, build: string, root = appsRoot()): { text: string; truncated: boolean } | null {
  if (!PACKAGE_RE.test(pkg) || !BUILD_RE.test(build)) throw bad('Bad build');
  if (!isDir(appDir(pkg, root)) || !isDir(path.join(appDir(pkg, root), 'builds')) || !isDir(buildDir(pkg, build, root))) return null;
  const r = readFile(path.join(buildDir(pkg, build, root), 'gradle.log'), MAX_LOG, true);
  if ('missing' in r) return null;
  if ('error' in r) throw bad(`gradle.log ${r.error}`, 409);
  let text = r.text;
  if (r.truncated) { const nl = text.indexOf('\n'); text = nl >= 0 ? text.slice(nl + 1) : text; }
  text = text.split('\n').map((l) => maskSecrets(l.length > 4096 ? l.slice(0, 4096) : l).replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, '')).join('\n');
  return { text, truncated: r.truncated };
}

/** A file in one of the app's build folders (the only files CodeWorks installs). build: the named one, else latest. */
export function artifactPath(pkg: unknown, build: unknown, file: unknown, root = appsRoot()): { path: string; kind: 'apk' | 'aab'; build: string; json: BuildJson } {
  if (typeof pkg !== 'string' || !PACKAGE_RE.test(pkg)) throw bad('Bad package');
  if (typeof file !== 'string' || !ARTIFACT_RE.test(file)) throw bad('Pick an APK from the drop folder.');
  if (build !== undefined && build !== null && build !== '' && (typeof build !== 'string' || !BUILD_RE.test(build))) throw bad('Bad build');
  if (!isDir(appDir(pkg, root)) || !isDir(path.join(appDir(pkg, root), 'builds'))) throw bad('That app is not in the drop folder.', 404);
  const names = buildNames(pkg, root);
  const name = typeof build === 'string' && build ? build : latestName(pkg, root, names.map((b) => b.name));
  const b = names.find((x) => x.name === name);
  if (!b) throw bad('That build is not in the drop folder.', 404);
  const p = path.join(buildDir(pkg, b.name, root), file);
  if (!fileStat(p)) throw bad('That file is not in the build folder.', 404);
  return { path: p, kind: file.toLowerCase().endsWith('.aab') ? 'aab' : 'apk', build: b.name, json: b.r.json };
}

/* ---------------- aapt2 dump badging ---------------- */

/** `aapt2 dump badging` output → what the APK says about itself. */
export function parseBadging(text: string): Badging {
  const b: Badging = { abis: [], permissions: [], debuggable: false };
  const attr = (line: string, k: string) => new RegExp(`\\b${k}='([^']*)'`).exec(line)?.[1];
  const pkg = /^package: (.*)$/m.exec(text)?.[1];
  if (pkg) {
    const name = attr(pkg, 'name');
    if (name && PACKAGE_RE.test(name)) b.package = name;
    const vc = int(attr(pkg, 'versionCode'));
    if (vc !== null) b.versionCode = vc;
    const vn = flatText(attr(pkg, 'versionName') ?? '', 60);
    if (vn) b.versionName = vn;
    const cs = int(attr(pkg, 'compileSdkVersion') ?? attr(pkg, 'platformBuildVersionCode'));
    if (cs !== null) b.compileSdk = cs;
  }
  const min = int(/^(?:minSdkVersion|sdkVersion):'(\d+)'/m.exec(text)?.[1]);
  if (min !== null) b.minSdk = min;
  const target = int(/^targetSdkVersion:'(\d+)'/m.exec(text)?.[1]);
  if (target !== null) b.targetSdk = target;
  const label = /^application-label:'([^']*)'/m.exec(text)?.[1] ?? /^application: .*?\blabel='([^']*)'/m.exec(text)?.[1];
  if (label && flatText(label, 80)) b.label = flatText(label, 80);
  const abis = /^native-code:(.*)$/m.exec(text)?.[1];
  if (abis) b.abis = [...abis.matchAll(/'([\w-]{1,32})'/g)].map((m) => m[1]);
  b.permissions = [...new Set([...text.matchAll(/^uses-permission(?:-sdk-23)?: name='([\w.]{1,200})'/gm)].map((m) => m[1]))].slice(0, 300);
  b.debuggable = /^application-debuggable\s*$/m.test(text);
  return b;
}

const badgingCache = new Map<string, Badging>();
/** The badging of an APK, cached by path + mtime + size. */
export function badgingOf(apk: string): Promise<Badging> {
  const st = fileStat(apk);
  if (!st) return Promise.reject(new Error('The APK is gone.'));
  const key = `${apk}|${st.mtimeMs}|${st.size}`;
  const hit = badgingCache.get(key);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve, reject) => {
    execFile(aapt2Path(), ['dump', 'badging', apk], { timeout: 30_000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err && !/^package: /m.test(String(stdout))) { reject(new Error(`aapt2 could not read it: ${flatText(String(stderr) || err.message, 200)}`)); return; }
      const b = parseBadging(String(stdout));
      for (const k of badgingCache.keys()) if (k.startsWith(`${apk}|`)) badgingCache.delete(k);
      if (badgingCache.size >= 100) badgingCache.delete(badgingCache.keys().next().value!);
      badgingCache.set(key, b);
      resolve(b);
    });
  });
}

/* ---------------- build errors into the Error inbox ---------------- */

/** Paths CodeWorks never opens (its Error inbox shows code around file:line): those stay in the message text only. */
const NEVER_OPEN_DIRS = profile().neverOpenAppDirs;
const neverOpen = (file: string) => NEVER_OPEN_DIRS.some((d) => file === d || file.startsWith(d + '/'));

/** Control, line-break, invisible and direction characters, and any white space but a plain space. */
const BAD_PATH_CHAR = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]|[^\S ]/;

/** One compiler/Gradle line → where (when it says) and what. */
export function parseBuildErrorLine(line: string): { message: string; file?: string; line?: number } {
  const t = line.trim();
  let m = /^[ew]:\s+file:\/\/(\/[^\s:]+):(\d+)(?::\d+)?\s+(.*)$/.exec(t); // Kotlin 2: e: file:///path/X.kt:12:5 message
  const url = !!m;
  if (!m) m = /^[ew]:\s+(\/[^\s:]+):\s*\((\d+),\s*\d+\):\s*(.*)$/.exec(t); // Kotlin 1: e: /path/X.kt: (12, 5): message
  if (!m) m = /^(?:ERROR:\s*)?(\/[^\s:]+):(\d+)(?::\d+)?:?\s*(?:AAPT:\s*)?(?:(?:error|warning):\s*)?(.*)$/i.exec(t); // javac / aapt: /path/X.java:12: error: message
  if (m) {
    let file = m[1];
    // Only a file:// URL is percent-encoded (spaces as %20); a plain path is taken as written.
    if (url) try { file = decodeURIComponent(file); } catch { /* keep it as written */ }
    const n = Number(m[2]);
    const message = m[3].trim() || t;
    // Decoding can bring back what the line itself couldn't hold (%0A is a new line): such a "path" is no file
    // CodeWorks opens or names on its own line, so only its name stays, as written, in the message.
    if (BAD_PATH_CHAR.test(file)) return { message: `${path.basename(m[1])}:${n}: ${message}` };
    if (neverOpen(path.normalize(file))) return { message: `${path.basename(file)}:${n}: ${message}` };
    return { message, file: path.normalize(file), line: n > 0 && n < 10_000_000 ? n : undefined };
  }
  return { message: t.replace(/^(?:e:|error:|ERROR:|\* What went wrong:)\s*/, '') || t };
}

/** A build.json → one Error inbox record per distinct error line (or one "build failed" when it failed without any). */
export function buildErrorRecords(pkg: string, b: BuildJson, build: string): ErrorRecord[] {
  const out: ErrorRecord[] = [];
  for (const l of [...new Set(b.errors)]) {
    const p = parseBuildErrorLine(l);
    out.push({ source: 'build', project: pkg, level: 'error', message: p.message, ...(p.file ? { file: p.file } : {}), ...(p.line ? { line: p.line } : {}), sample: l });
  }
  if (!out.length && !b.ok) out.push({ source: 'build', project: pkg, level: 'error', message: 'The Android build failed (no error lines were captured; see gradle.log)', sample: `${pkg} build ${build} failed` });
  return out;
}

interface SeenStore { get(): Record<string, number>; set(v: Record<string, number>): void }

/**
 * Polls the drop folder: each new (or rewritten) build.json with ok:false or errors goes into the Error inbox. A later
 * ok build doesn't mark them fixed. What was seen (package/build → build.json's mtime) is kept across restarts.
 */
export class BuildWatcher {
  constructor(private record: (rs: ErrorRecord[]) => void, private store: SeenStore, private root: () => string = appsRoot) {}

  tick(): number {
    const root = this.root();
    const seen = this.store.get();
    const next: Record<string, number> = {};
    const records: ErrorRecord[] = [];
    let changed = false;
    for (const pkg of appPackages(root)) {
      const dir = path.join(root, pkg, 'builds');
      if (!isDir(dir)) continue;
      let names: string[];
      try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && BUILD_RE.test(d.name)).map((d) => d.name); } catch { continue; }
      for (const build of names) {
        const st = fileStat(path.join(dir, build, 'build.json'));
        if (!st) continue;
        const key = `${pkg}/${build}`;
        next[key] = st.mtimeMs;
        if (seen[key] === st.mtimeMs) continue;
        changed = true;
        const r = readBuild(pkg, build, root);
        if (!r.broken) records.push(...buildErrorRecords(pkg, r.json, build));
      }
    }
    if (changed || Object.keys(seen).length !== Object.keys(next).length) this.store.set(next);
    if (records.length) this.record(records);
    return records.length;
  }
}

/** Start polling the drop folder every 10 s (called once at startup). */
export function startAndroidApps(ctx: Ctx): { watcher: BuildWatcher; stop(): void } {
  const inbox = errorInbox(ctx);
  const w = new BuildWatcher((rs) => inbox.recordMany(rs), {
    get: () => ctx.kv.get<Record<string, number>>('androidBuildsSeen', {}), set: (v) => ctx.kv.set('androidBuildsSeen', v),
  });
  const tick = () => { try { w.tick(); } catch { /* keep going */ } };
  const first = setTimeout(tick, 3000);
  first.unref();
  const every = setInterval(tick, 10_000);
  every.unref();
  return { watcher: w, stop: () => { clearTimeout(first); clearInterval(every); } };
}

/* ---------------- installing an APK ---------------- */

export const INSTALL_TIMEOUT_MS = 180_000;

/** adb's own words, kept readable (newlines stay, control characters go), at most 4,000 characters. */
const keepText = (s: string) => s.replace(/\r\n?/g, '\n').replace(/\u001b\[[\d;]*[A-Za-z]/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, '').trim().slice(0, 4000);

/** What the phone said to `adb install`, in plain words. */
export function installResult(r: AdbResult): { ok: boolean; output: string; message: string } {
  const output = keepText(`${r.stdout}\n${r.stderr}`);
  if (r.timedOut) return { ok: false, output, message: 'The install did not finish within 3 minutes. Check the phone: it may be asking you to confirm.' };
  if (r.code === 0 && /^Success\s*$/m.test(r.stdout)) return { ok: true, output, message: 'Installed.' };
  const code = /\b(INSTALL_[A-Z_]+|DELETE_[A-Z_]+)\b/.exec(output)?.[1];
  let message: string;
  if (code === 'INSTALL_FAILED_UPDATE_INCOMPATIBLE' || /signatures do not match/i.test(output))
    message = 'The phone has this app signed with a different key (for example the Play Store version). Installing this build would need uninstalling the app first, which deletes its data; CodeWorks never uninstalls on your daily phone (on the test phone, use Uninstall first).';
  else if (code === 'INSTALL_FAILED_VERSION_DOWNGRADE') message = 'The phone has a newer version of this app than this build. Android does not install an older version over a newer one.';
  else if (/advanced protection/i.test(output)) message = 'Advanced Protection on the phone blocks installing apps from outside the Play Store.';
  else if (code === 'INSTALL_FAILED_USER_RESTRICTED') message = 'The phone refused the install: "Install via USB" is off, or the prompt on the phone was declined.';
  else if (code === 'INSTALL_FAILED_OLDER_SDK') message = 'The phone\'s Android version is older than this app needs (its minSdk).';
  else if (code === 'INSTALL_FAILED_INSUFFICIENT_STORAGE') message = 'The phone does not have enough free storage.';
  else if (code === 'INSTALL_FAILED_NO_MATCHING_ABIS') message = 'This build has no native code for the phone\'s processor type.';
  else if (code === 'INSTALL_FAILED_TEST_ONLY') message = 'This APK is marked test-only; Android Studio builds like that are not installed by CodeWorks.';
  else if (code === 'INSTALL_PARSE_FAILED_NO_CERTIFICATES' || code === 'INSTALL_PARSE_FAILED_UNEXPECTED_EXCEPTION') message = 'The phone could not read this APK (it is not signed, or it is damaged).';
  else message = code ? `The phone refused the install (${code}).` : 'The install failed.';
  return { ok: false, output, message };
}

/* ---------------- an app on a phone ---------------- */

export interface Permission { name: string; granted: boolean }
export interface PackageInfo {
  installed: boolean; versionName?: string; versionCode?: number; firstInstallTime?: string; lastUpdateTime?: string;
  installer?: string; debuggable?: boolean; permissions?: Permission[];
}

/**
 * `dumpsys package PKG` → the package's own block under "Packages:" (not "Hidden system packages:"): versions, install
 * times, installer, DEBUGGABLE, and user 0's runtime permissions (not installed for user 0 = not installed). Anything not
 * found is left out.
 */
export function parseDumpsysPackage(text: string, pkg: string): PackageInfo {
  const all = text.split('\n');
  const start = all.findIndex((l) => l.trimEnd() === 'Packages:');
  if (start < 0) return { installed: false };
  // Only inside the "Packages:" section (it ends at the next unindented line, e.g. "Hidden system packages:").
  let end = all.findIndex((l, i) => i > start && /^\S/.test(l));
  if (end < 0) end = all.length;
  const head = all.findIndex((l, i) => i > start && i < end && new RegExp(`^\\s+Package \\[${pkg.replace(/\./g, '\\.')}\\] \\(`).test(l));
  if (head < 0) return { installed: false };
  const indent = /^\s*/.exec(all[head])![0].length;
  const block: string[] = [];
  for (let i = head + 1; i < end; i++) {
    const l = all[i];
    if (l.trim() && /^\s*/.exec(l)![0].length <= indent) break;
    block.push(l);
  }
  // The phone's main user (0): its own lines come first, then the package's. Not installed for user 0 = not installed.
  const userLine = (i: number) => /^\s+User \d+:/.test(block[i]);
  let user = block.findIndex((l) => /^\s+User 0:/.test(l));
  if (user < 0) user = block.findIndex((_l, i) => userLine(i));
  if (user >= 0 && /^\s+User 0:.*\binstalled=false\b/.test(block[user])) return { installed: false };
  const userEnd = user < 0 ? -1 : (() => { const n = block.findIndex((_l, i) => i > user && userLine(i)); return n < 0 ? block.length : n; })();
  const own = user < 0 ? [] : block.slice(user, userEnd);
  const info: PackageInfo = { installed: true };
  const val = (k: string) => { for (const l of [...own, ...block]) { const m = new RegExp(`(?:^|\\s)${k}=(\\S[^\\n]*?)(?:\\s+\\w+=|\\s*$)`).exec(l); if (m) return m[1].trim(); } return undefined; };
  const vc = int(val('versionCode'));
  if (vc !== null) info.versionCode = vc;
  const vn = flatText(val('versionName') ?? '', 60);
  if (vn) info.versionName = vn;
  const t = (k: string) => { const v = val(k); return v && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v) ? v : undefined; };
  const first = t('firstInstallTime'), last = t('lastUpdateTime');
  if (first) info.firstInstallTime = first;
  if (last) info.lastUpdateTime = last;
  const inst = val('installerPackageName');
  if (inst && PACKAGE_RE.test(inst)) info.installer = inst;
  const flags = block.find((l) => /^\s+flags=\[/.test(l));
  if (flags) info.debuggable = /\bDEBUGGABLE\b/.test(flags);
  // Runtime permissions: under user 0's "User 0:" line, "runtime permissions:" then "name: granted=true|false, flags=[...]".
  if (user >= 0) {
    const rp = own.findIndex((l) => /^\s+runtime permissions:\s*$/.test(l));
    if (rp >= 0) {
      const perms: Permission[] = [];
      for (let i = rp + 1; i < own.length; i++) {
        const m = /^\s+([\w.]{1,200}): granted=(true|false)\b/.exec(own[i]);
        if (!m) break;
        perms.push({ name: m[1], granted: m[2] === 'true' });
      }
      info.permissions = perms;
    } else info.permissions = [];
  }
  return info;
}

/** `dumpsys deviceidle whitelist` ("system,pkg,uid" / "user,pkg,uid" / "system-excidle,pkg,uid") → packages fully exempt. */
export function parseDeviceIdleWhitelist(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/^\s*(system|user),([\w.]+),\d+\s*$/gm)) out.add(m[2]);
  return out;
}

/** `cmd appops get PKG RUN_ANY_IN_BACKGROUND` → the mode ("No operations." = default, which allows). */
export function parseRunAnyInBackground(text: string): 'allow' | 'ignore' | null {
  const m = /RUN_ANY_IN_BACKGROUND:\s*(\w+)/.exec(text);
  if (m) return m[1] === 'ignore' || m[1] === 'deny' ? 'ignore' : m[1] === 'allow' || m[1] === 'default' ? 'allow' : null;
  return /^No operations\.?\s*$/m.test(text) ? 'allow' : null;
}

export type Battery = 'unrestricted' | 'optimized' | 'restricted' | 'unknown';
/** Battery usage as Settings shows it: exempt from Doze = Unrestricted; background not allowed = Restricted; else Optimized. */
export function batteryOf(pkg: string, whitelist: string | null, appops: string | null): Battery {
  if (whitelist !== null && parseDeviceIdleWhitelist(whitelist).has(pkg)) return 'unrestricted';
  const mode = appops === null ? null : parseRunAnyInBackground(appops);
  if (mode === 'ignore') return 'restricted';
  if (mode === 'allow' && whitelist !== null) return 'optimized';
  return 'unknown';
}

export const ROLES = { assistant: 'android.app.role.ASSISTANT', dialer: 'android.app.role.DIALER', sms: 'android.app.role.SMS', browser: 'android.app.role.BROWSER', home: 'android.app.role.HOME' } as const;
/** `cmd role get-role-holders ROLE` → the holders (separated by ";" or new lines). */
export function parseRoleHolders(text: string): string[] { return text.split(/[;\s]+/).filter((x) => PACKAGE_RE.test(x)); }

/** `cmd package resolve-activity --brief ...` → the "pkg/activity" line, only for this package. */
export function parseResolveActivity(text: string, pkg: string): string | null {
  for (const l of text.split('\n').map((x) => x.trim()).reverse()) {
    const m = /^([A-Za-z]\w*(?:\.[A-Za-z_]\w*)+)\/([\w.$]{1,300})$/.exec(l);
    if (m) return m[1] === pkg ? l : null;
  }
  return null;
}

/**
 * `cmd package query-activities --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER PKG` → one
 * of this package's launcher activities. Used when resolve-activity answers with the chooser (the app has two or more,
 * as a debug build with LeakCanary's "Leaks" icon does): one in the app's own namespace (`PKG/.Main`) first.
 */
export function parseQueryActivities(text: string, pkg: string): string | null {
  const found: string[] = [];
  for (const l of text.split('\n').map((x) => x.trim())) {
    const m = /^([A-Za-z]\w*(?:\.[A-Za-z_]\w*)+)\/([\w.$]{1,300})$/.exec(l);
    if (m && m[1] === pkg) found.push(l);
  }
  return found.find((a) => a.startsWith(`${pkg}/.`)) ?? found[0] ?? null;
}

/** `pm list packages -3 --show-versioncode` → packages and their versionCode. */
export function parsePmListVersions(text: string): Array<{ package: string; versionCode?: number }> {
  const out = new Map<string, number | undefined>();
  for (const l of text.split('\n')) {
    const m = /^package:([A-Za-z]\w*(?:\.[A-Za-z_]\w*)+)(?:\s+versionCode:(\d{1,15}))?\s*$/.exec(l.trim());
    if (m) out.set(m[1], m[2] ? Number(m[2]) : undefined);
  }
  return [...out].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([p, v]) => (v === undefined ? { package: p } : { package: p, versionCode: v }));
}

const shell = (serial: string, args: string[], timeoutMs = 15_000) =>
  adb(['-s', serial, 'shell', ...args], { timeoutMs }).catch((e: Error): AdbResult => ({ code: null, stdout: '', stderr: e.message, timedOut: false }));

export interface AppOnDevice extends PackageInfo { package: string; fromPlay?: boolean; running?: boolean; battery?: Battery; roles?: string[] }
export async function appOnDevice(serial: string, pkg: string): Promise<AppOnDevice> {
  if (!PACKAGE_RE.test(pkg)) throw bad('Bad package');
  const d = await shell(serial, ['dumpsys', 'package', pkg]);
  if (d.code !== 0) throw bad(`Could not read the app from the phone${d.stderr.trim() ? `: ${flatText(d.stderr, 160)}` : '.'}`, 502);
  const info = parseDumpsysPackage(d.stdout, pkg);
  if (!info.installed) return { package: pkg, installed: false };
  const roleNames = Object.keys(ROLES) as Array<keyof typeof ROLES>;
  const [pid, wl, ops, ...roles] = await Promise.all([
    shell(serial, ['pidof', pkg]), shell(serial, ['dumpsys', 'deviceidle', 'whitelist']), shell(serial, ['cmd', 'appops', 'get', pkg, 'RUN_ANY_IN_BACKGROUND']),
    ...roleNames.map((r) => shell(serial, ['cmd', 'role', 'get-role-holders', ROLES[r]])),
  ]);
  const out: AppOnDevice = { package: pkg, ...info };
  if (info.installer !== undefined || /installerPackageName=null/.test(d.stdout)) out.fromPlay = info.installer === 'com.android.vending';
  // pidof exits 1 with nothing printed when the app isn't running; anything else (no pidof, an error) is unknown.
  if (pid.code === 0 && /^\s*\d+(\s+\d+)*\s*$/.test(pid.stdout)) out.running = true;
  else if (pid.code === 1 && !pid.stdout.trim() && !pid.stderr.trim()) out.running = false;
  out.battery = batteryOf(pkg, wl.code === 0 ? wl.stdout : null, ops.code === 0 ? ops.stdout : null);
  if (roles.some((r) => r.code === 0)) out.roles = roleNames.filter((_r, i) => roles[i].code === 0 && parseRoleHolders(roles[i].stdout).includes(pkg));
  return out;
}

/** Open the app's launcher activity. */
export async function launchApp(serial: string, pkg: string): Promise<{ ok: boolean; activity?: string; message: string; output: string }> {
  if (!PACKAGE_RE.test(pkg)) throw bad('Bad package');
  const r = await shell(serial, ['cmd', 'package', 'resolve-activity', '--brief', '-c', 'android.intent.category.LAUNCHER', pkg]);
  let activity = r.code === 0 ? parseResolveActivity(r.stdout, pkg) : null;
  let said = r.stdout + '\n' + r.stderr;
  if (!activity) {
    // Two or more launcher activities: resolve-activity names the chooser (android/...ResolverActivity), not one of them.
    const q = await shell(serial, ['cmd', 'package', 'query-activities', '--brief', '-a', 'android.intent.action.MAIN', '-c', 'android.intent.category.LAUNCHER', pkg]);
    activity = q.code === 0 ? parseQueryActivities(q.stdout, pkg) : null;
    said += '\n' + q.stdout + '\n' + q.stderr;
  }
  if (!activity) return { ok: false, message: 'That app has no launcher screen on this phone (or it is not installed).', output: keepText(said) };
  // `adb shell` hands its words to the phone's shell: an inner-class name ($) is quoted so it stays one word.
  const s = await shell(serial, ['am', 'start', '-n', activity.includes('$') ? `'${activity}'` : activity]);
  const output = keepText(s.stdout + '\n' + s.stderr);
  const ok = s.code === 0 && !/^Error\b|Exception/m.test(output);
  return { ok, activity, message: ok ? 'Started.' : 'The phone did not start the app.', output };
}

/** Force-stop the app (what Settings › Force stop does; nothing is deleted). */
export async function stopApp(serial: string, pkg: string): Promise<{ ok: boolean; message: string; output: string }> {
  if (!PACKAGE_RE.test(pkg)) throw bad('Bad package');
  const r = await shell(serial, ['am', 'force-stop', pkg]);
  const output = keepText(r.stdout + '\n' + r.stderr);
  const ok = r.code === 0 && !/^Error\b|Exception/m.test(output);
  return { ok, message: ok ? 'Stopped.' : 'The phone did not stop the app.', output };
}

export interface InstalledApp { package: string; versionCode?: number; versionName?: string; dropFolder?: { build: string; versionCode: number | null; versionName: string; newer: boolean } }
/** The phone's own (third-party) apps; those in the drop folder get their versionName and the latest build to compare. */
export async function installedApps(serial: string, root = appsRoot()): Promise<InstalledApp[]> {
  const r = await shell(serial, ['pm', 'list', 'packages', '-3', '--show-versioncode']);
  if (r.code !== 0) throw bad(`Could not list the apps${r.stderr.trim() ? `: ${flatText(r.stderr, 160)}` : '.'}`, 502);
  const list: InstalledApp[] = parsePmListVersions(r.stdout);
  const ours = new Map(listApps(root).filter((a) => a.latest && !a.latest.broken).map((a) => [a.package, a.latest!]));
  await Promise.all(list.filter((a) => ours.has(a.package)).slice(0, 20).map(async (a) => {
    const l = ours.get(a.package)!;
    a.dropFolder = { build: l.build, versionCode: l.versionCode, versionName: l.versionName, newer: l.ok && l.versionCode !== null && a.versionCode !== undefined && l.versionCode > a.versionCode };
    const d = await shell(serial, ['dumpsys', 'package', a.package]);
    const vn = d.code === 0 ? parseDumpsysPackage(d.stdout, a.package).versionName : undefined;
    if (vn) a.versionName = vn;
  }));
  return list;
}

/* ---------------- the test phone only: uninstall and clear app data ---------------- */

/** Uninstall and Clear app data may take a while on a slow phone. */
export const REMOVE_TIMEOUT_MS = 60_000;

/** `pm list packages -s` → the phone's system packages (part of Android or the phone's maker). */
export function parsePmList(text: string): Set<string> {
  const out = new Set<string>();
  for (const l of text.split('\n')) {
    const m = /^package:([A-Za-z]\w*(?:\.[A-Za-z_]\w*)+)\s*$/.exec(l.trim());
    if (m) out.add(m[1]);
  }
  return out;
}

/** Whether this package is a system app on this phone. Throws 502 when the phone can't say (never guessed as "no"). */
export async function isSystemPackage(serial: string, pkg: string): Promise<boolean> {
  const r = await shell(serial, ['pm', 'list', 'packages', '-s']);
  if (r.code !== 0 || !/^package:/m.test(r.stdout)) throw bad(`Could not check whether ${pkg} is a system app${r.stderr.trim() ? `: ${flatText(r.stderr, 160)}` : '.'}`, 502);
  return parsePmList(r.stdout).has(pkg);
}

export interface RemoveResult { ok: boolean; message: string; output: string }

/** `adb -s S uninstall PKG` (no -k: the app's data goes too), with adb's own words. */
export async function uninstallApp(serial: string, pkg: string): Promise<RemoveResult> {
  if (!PACKAGE_RE.test(pkg)) throw bad('Bad package');
  const r = await adb(['-s', serial, 'uninstall', pkg], { timeoutMs: REMOVE_TIMEOUT_MS })
    .catch((e: Error): AdbResult => ({ code: null, stdout: '', stderr: e.message, timedOut: false }));
  const output = keepText(r.stdout + '\n' + r.stderr);
  if (r.timedOut) return { ok: false, output, message: 'The uninstall did not finish within a minute. Check the phone.' };
  const ok = r.code === 0 && /^Success\s*$/m.test(r.stdout);
  return { ok, output, message: ok ? 'Uninstalled.' : 'The phone did not uninstall the app.' };
}

/** `adb -s S shell pm clear PKG`: the app's data and cache deleted (what Settings › Clear storage does). */
export async function clearAppData(serial: string, pkg: string): Promise<RemoveResult> {
  if (!PACKAGE_RE.test(pkg)) throw bad('Bad package');
  const r = await shell(serial, ['pm', 'clear', pkg], REMOVE_TIMEOUT_MS);
  const output = keepText(r.stdout + '\n' + r.stderr);
  if (r.timedOut) return { ok: false, output, message: 'Clearing the app data did not finish within a minute. Check the phone.' };
  const ok = r.code === 0 && /^Success\s*$/m.test(r.stdout);
  return { ok, output, message: ok ? 'App data cleared.' : "The phone did not clear the app's data." };
}
