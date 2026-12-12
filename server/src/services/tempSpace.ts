import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import { TEMP_ROOT } from '../config.js';
import { launchFolder } from './bridgeCaller.js';
import { listProjectDirs, scanRootsOf } from './projects.js';
import { projectFolderOf } from './sessions.js';
import type { SessionView } from '../lib/state.js';
import { TEST_FOLDER, isTestFolder } from '../lib/testRuns.js';
import { profile } from '../profile/index.js';

/**
 * Temp space. /tmp is a memory-backed filesystem (tmpfs) with a per-user
 * limit (a disk quota); when the owner's share is used up, every session's commands fail with "Disk quota exceeded"
 * and their output is lost. This measures, in the background, how full it is against that limit, how much each Claude
 * Code session holds (Claude Code keeps a session's temp files in /tmp/claude-<uid>/<folder slug>/<session id>/), and
 * the temp files no session's folder holds (loose files and folders in /tmp, such as ones tests made and never
 * removed), grouped by their name patterns. The Conversation window's Temp gauge and Temp cleanup button, and the top
 * bar's alert past ALERT_PERCENT, show it (web/src/win/parts/TempSpace.tsx). It only ever reads: it never removes
 * anything.
 *
 * How it reads the limit: the quotactl_fd system call (Q_GETQUOTA for the user's own id, which needs no special rights)
 * through a short Python script, since Node can't make the call and the `quota` program isn't installed. Where /tmp has
 * no quota (or the call fails), it falls back to how full /tmp itself is (statvfs) and says so. Walking 100,000+ entries
 * takes seconds, so the walk runs in that script as a separate, lower-priority process, every WALK_EVERY_MS (sooner when
 * the space fills fast), and the limit alone is read every QUOTA_EVERY_MS. Nothing waits on it: the windows show the last
 * reading and its age.
 */

export const QUOTA_EVERY_MS = 60_000;
export const WALK_EVERY_MS = 10 * 60_000;
/** A walk asked for again (the gauge's Refresh) within this long of the last one starting is not started again. */
export const WALK_MIN_GAP_MS = 30_000;
/** The limit's fill went up by this many points since the last walk: walk again sooner (no closer than SOON_GAP_MS). */
export const SOON_POINTS = 5;
export const SOON_GAP_MS = 2 * 60_000;
/** From here the top bar warns. */
export const ALERT_PERCENT = 80;
export const FIRST_WALK_MS = 20_000;
const WALK_TIMEOUT_MS = 180_000;
/** Most name patterns kept for loose temp files, and most items kept per session. */
export const MAX_PATTERNS = 10;
export const MAX_ITEMS = 12;
/** How many loose names must share a start for a name with no digit after it to count as made up (groupLoose). */
export const SHARED_PREFIX = 3;
const MAX_NAME = 120;

/**
 * The measuring script. argv: root folder, mode ('quota' or 'walk'), how many of the biggest entries to keep per folder.
 * Prints one JSON object. Sizes are what the files
 * take (blocks), counted for files owned by this user only (what the quota counts); a file with several hard links is
 * counted once. It stays on /tmp's own filesystem and never follows a symbolic link.
 */
export const PY_MEASURE = String.raw`
import ctypes, heapq, json, os, stat, struct, sys, time
root, mode = sys.argv[1], sys.argv[2]
keep = int(sys.argv[3]) if len(sys.argv) > 3 else 5
uid = os.getuid()
out = {'uid': uid}
def quota():
    try:
        libc = ctypes.CDLL(None, use_errno=True)
        fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
        try:
            buf = ctypes.create_string_buffer(72)
            r = libc.syscall(443, fd, (0x800007 << 8) | 0, uid, buf)
            err = ctypes.get_errno()
        finally:
            os.close(fd)
        if r != 0:
            return None, os.strerror(err)
        bh, bs, cur, ih, isf, ci, bt, it, valid = struct.unpack('8QI4x', buf.raw)
        return {'hard': bh * 1024, 'soft': bs * 1024, 'used': cur, 'files': ci, 'fileHard': ih}, None
    except Exception as e:
        return None, str(e)[:200]
q, qe = quota()
out['quota'] = q
if qe: out['quotaError'] = qe
try:
    v = os.statvfs(root)
    out['fs'] = {'size': v.f_blocks * v.f_frsize, 'avail': v.f_bavail * v.f_frsize, 'used': (v.f_blocks - v.f_bfree) * v.f_frsize}
except OSError:
    out['fs'] = None
def lst(p):
    try:
        return os.lstat(p)
    except OSError:
        return None
if mode == 'walk':
    t0 = time.time()
    dev = os.stat(root).st_dev
    seen = set()
    def own(st):
        if st.st_uid != uid:
            return 0
        if st.st_nlink > 1 and not stat.S_ISDIR(st.st_mode):
            if st.st_ino in seen:
                return 0
            seen.add(st.st_ino)
        return st.st_blocks * 512
    def tree(p, st):
        # One entry and everything under it, with a stack (never recursion: a tree of any depth is fine): the bytes
        # and entries this user owns, and the newest change. Stays on the root's filesystem; never follows a link.
        b = own(st); n = 1 if st.st_uid == uid else 0; newest = st.st_mtime
        if not stat.S_ISDIR(st.st_mode) or st.st_dev != dev:
            return b, n, newest
        stack = [p]
        while stack:
            d = stack.pop()
            try:
                it = os.scandir(d)
            except OSError:
                continue
            with it:
                for e in it:
                    try:
                        s = e.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    if s.st_mtime > newest: newest = s.st_mtime
                    if s.st_uid == uid:
                        b += own(s); n += 1
                    if stat.S_ISDIR(s.st_mode) and s.st_dev == dev:
                        stack.append(e.path)
        return b, n, newest
    def children(p):
        try:
            return list(os.scandir(p))
        except OSError:
            return []
    top, sessions, shared = [], [], []
    mine = 'claude-%d' % uid
    for e in children(root):
        st = lst(e.path)
        if st is None:
            continue
        isdir = stat.S_ISDIR(st.st_mode)
        if e.name == mine and isdir and st.st_uid == uid and st.st_dev == dev:
            for s in children(e.path):
                sst = lst(s.path)
                if sst is None:
                    continue
                if s.name.startswith('-') and stat.S_ISDIR(sst.st_mode) and sst.st_dev == dev:
                    for sid in children(s.path):
                        ist = lst(sid.path)
                        if ist is None:
                            continue
                        if not (stat.S_ISDIR(ist.st_mode) and ist.st_dev == dev):
                            b, n, m = tree(sid.path, ist)
                            shared.append([s.name + '/' + sid.name, b, n, m])
                            continue
                        # A session folder: its own entries, and inside each folder of it the biggest few.
                        b = own(ist); n = 1; m = ist.st_mtime; rows = []
                        for c in children(sid.path):
                            cst = lst(c.path)
                            if cst is None:
                                continue
                            if stat.S_ISDIR(cst.st_mode) and cst.st_dev == dev:
                                cb = own(cst); cn = 1 if cst.st_uid == uid else 0; cm = cst.st_mtime; inner = []
                                for g in children(c.path):
                                    gst = lst(g.path)
                                    if gst is None:
                                        continue
                                    gb, gn, gm = tree(g.path, gst)
                                    cb += gb; cn += gn; cm = max(cm, gm)
                                    inner.append([c.name + '/' + g.name, gb, gn, gm])
                                rows.append([c.name, cb, cn, cm, heapq.nlargest(keep, inner, key=lambda r: r[1])])
                            else:
                                cb, cn, cm = tree(c.path, cst)
                                rows.append([c.name, cb, cn, cm, []])
                            b += cb; n += cn; m = max(m, cm)
                        rows = heapq.nlargest(keep * 2, rows, key=lambda r: r[1])
                        sessions.append([s.name, sid.name, b, n, m, rows])
                else:
                    b, n, m = tree(s.path, sst)
                    shared.append([s.name, b, n, m])
            continue
        # Loose entries: sockets and pipes (programs talking through them) are left out; so is what this user doesn't own.
        if stat.S_ISSOCK(st.st_mode) or stat.S_ISFIFO(st.st_mode):
            continue
        b, n, m = tree(e.path, st)
        if n:
            top.append([e.name, b, n, m, 1 if isdir else 0])
    out['top'] = top
    out['sessions'] = sessions
    out['shared'] = shared
    out['took'] = round(time.time() - t0, 2)
json.dump(out, sys.stdout, separators=(',', ':'))
`;

/** One raw row: a name, the bytes and entries this user owns in it, and its newest change (seconds). */
type Row4 = [string, number, number, number];
export interface RawMeasure {
  uid: number;
  quota: { hard: number; soft: number; used: number; files: number; fileHard: number } | null;
  quotaError?: string;
  fs: { size: number; avail: number; used: number } | null;
  /** Loose entries of the root (sockets and pipes left out): name, bytes, entries, newest, 1 for a folder. */
  top?: Array<[string, number, number, number, number]>;
  /** Session folders: folder slug, session id, bytes, entries, newest, and its biggest entries, each with its own biggest inside. */
  sessions?: Array<[string, string, number, number, number, Array<[string, number, number, number, Row4[]]>]>;
  /** Claude Code's own temp files that are in no session's folder. */
  shared?: Row4[];
  took?: number;
}

/** How full the space is: against the user's limit ('quota'), or /tmp itself when there is no limit ('filesystem'). */
export interface TempLimit { source: 'quota' | 'filesystem'; bytes: number; used: number; percent: number; files?: number; fileLimit?: number; note?: string }
/** An entry of a session's folder (its size counts everything under it), with the biggest entries inside it. */
export interface TempItem { path: string; bytes: number; files: number; newest: number; inside?: TempItem[] }
/** A session's temp folder. `ended`: no session CodeWorks knows as running uses it. */
export interface TempSession { id: string; slug: string; project: string | null; bytes: number; files: number; newest: number; ended?: boolean }
export interface TempPattern { pattern: string; count: number; dirs: number; bytes: number; files: number; newest: number }
export interface TempState {
  /** When the limit was last read. */
  at: number;
  /** When the last walk finished (0: none yet), and whether one is running now. */
  walkedAt: number;
  walking: boolean;
  /** How long the last walk took (ms). */
  took?: number;
  /** Why the limit, or the walk, couldn't be read last time (each until the next one works), and both in one line. */
  limitError?: string;
  walkError?: string;
  error?: string;
  root: string;
  /** Claude Code's folder of session folders (<root>/claude-<uid>). */
  base: string;
  limit: TempLimit | null;
  /** Everything the walk found this user owns there, and the share of the limit it couldn't see (open deleted files, unreadable folders). */
  seen: number;
  unseen: number;
  sessions: TempSession[];
  projects: Array<{ path: string; name: string; bytes: number; sessions: number }>;
  /** Temp files and folders that no session's folder holds (programs' own working folders aside: `system`). */
  loose: { bytes: number; count: number; patterns: TempPattern[]; more: number };
  /** Programs' own temp entries (tmux's, ssh's, the desktop's, browsers' profiles): never to be removed by hand, never listed. */
  system: { bytes: number; count: number };
  /** Claude Code's own temp files outside every session's folder (its shared caches). */
  shared: { bytes: number; files: number };
}
/** A session folder with where it is. */
export type TempFolder = TempSession & { folder: string };
export interface TempDetail {
  state: TempState;
  session: (TempFolder & { items: TempItem[] }) | null;
  mine: TempFolder[];
  /** This project's ended sessions' folders unchanged for ENDED_DAYS or more: the ones Temp cleanup may name as removable. */
  removable: TempFolder[];
  /** ENDED_DAYS, for the message's wording. */
  endedDays: number;
  looseItems: TempItem[];
}

/** Claude Code's name for a folder's temp and transcript folders: every character but a letter or digit becomes '-'. */
export const slugOf = (dir: string): string => dir.replace(/[^a-zA-Z0-9]/g, '-');

/**
 * Text from the file system, safe to show and to put in a message: no control characters, no characters that turn or
 * hide text (bidirectional marks, zero-width ones), not too long.
 */
export function cleanName(s: string, max = MAX_NAME): string {
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '?');
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/**
 * Programs' own working entries in /tmp: tmux's sockets (CodeWorks' own sessions live there), ssh's agent folders, the
 * desktop's, systemd's private folders, Claude Code's, browsers' profiles, Java's. Removing one breaks a running program,
 * so they are never listed for Temp cleanup, only counted.
 */
export const SYSTEM_ENTRY = /^(?:tmux-\d+|ssh-|\.X\d*-lock|\.X11-unix|\.ICE-unix|\.font-unix|\.XIM-unix|\.Test-unix|systemd-private-|snap-private-tmp|claude-\d+$|\.org\.chromium\.|\.com\.google\.Chrome|puppeteer_dev_chrome_profile-|playwright_chromiumdev_profile-|playwright_firefoxdev_profile-|pulse-|dbus-|hsperfdata_|vscode-|\.vscode|node-compile-cache|v8-compile-cache|tracker-extract|gdm|\.esd-)/;

/** A segment that looks made up by a program (a random or numbered part): holds a digit, or mixes upper and lower case. */
const randomish = (seg: string) => /\d/.test(seg) || (seg.length >= 6 && /[a-z]/.test(seg) && /[A-Z]/.test(seg));

/**
 * The name pattern of a loose temp entry, so thousands made by one test show as one line: the made-up parts at the end
 * become "…" ("prop-k3j2h1" and "prop-x9q2" are both "prop-…"; "tmpk2j3h4l5" is "tmp…"; "report-1a2b.json" is
 * "report-….json"; a name made up from end to end, such as a UUID, is "…"). A name with nothing made up stays as it is.
 */
export function loosePattern(name: string): string {
  const ext = /^(.+?)(\.[A-Za-z]{1,5})$/.exec(name);
  const base = ext ? ext[1] : name;
  const tail = ext ? ext[2] : '';
  const parts = base.split(/([-_.])/); // segments with their separators between them
  let end = parts.length;
  // Drop made-up segments with the separator before each: random-looking ones, empty ones (between two separators), and
  // short ones followed by "_" once a random one went (a random suffix may hold underscores: "hw-check-2cpsm_z_Q4").
  let dropped = false;
  while (end > 1 && (randomish(parts[end - 1]) || parts[end - 1] === '' || (dropped && parts[end] === '_' && parts[end - 1].length <= 3))) { end -= 2; dropped = true; }
  if (end < parts.length) {
    if (end === 1 && randomish(parts[0])) return `…${tail}`;
    const kept = parts.slice(0, Math.max(1, end)).join('');
    const sep = parts[end] ?? '';
    return `${kept}${sep}…${tail}`;
  }
  // No separator before the made-up part: Python's "tmp" + 8 random characters, or a word followed by digits and letters
  // ("tmpk2j3h4l5", "session42ab").
  if (/^tmp[a-z0-9_]{6,12}$/.test(base)) return `tmp…${tail}`;
  const glued = /^([A-Za-z]{2,})(\d[A-Za-z0-9]{3,})$/.exec(base);
  if (glued) return `${glued[1]}…${tail}`;
  return name;
}

/** Group loose entries by name pattern, biggest first. Programs' own entries (SYSTEM_ENTRY) are counted apart. */
export function groupLoose(rows: NonNullable<RawMeasure['top']>, max = MAX_PATTERNS): TempState['loose'] & { system: TempState['system'] } {
  const by = new Map<string, TempPattern>();
  const mine = rows.filter(([name]) => !SYSTEM_ENTRY.test(name));
  const system = rows.filter(([name]) => SYSTEM_ENTRY.test(name)).reduce((acc, r) => ({ bytes: acc.bytes + r[1], count: acc.count + 1 }), { bytes: 0, count: 0 });
  // A made-up part may hold no digit ("prop-dbagxkqe" beside "prop-k3j2h1"): a name left whole whose start, up to its
  // last separator, is shared by SHARED_PREFIX names or more goes with them.
  // Only for a generated-looking end: 4 characters or more, and no file extension ("data.json" and "data.csv" stay apart).
  const prefixOf = (name: string) => { const m = /^(.+[-_])([^-_.]{4,})$/.exec(name); return m ? m[1] : null; };
  const shared = new Map<string, number>();
  for (const [name] of mine) { const x = prefixOf(name); if (x) shared.set(x, (shared.get(x) ?? 0) + 1); }
  let bytes = 0;
  for (const [name, b, n, m, dir] of mine) {
    bytes += b;
    let pat = loosePattern(name);
    const pre = pat === name ? prefixOf(name) : null;
    if (pre && (shared.get(pre) ?? 0) >= SHARED_PREFIX) pat = `${pre}…`;
    const p = cleanName(pat);
    const g = by.get(p) ?? { pattern: p, count: 0, dirs: 0, bytes: 0, files: 0, newest: 0 };
    g.count++; g.dirs += dir ? 1 : 0; g.bytes += b; g.files += n; g.newest = Math.max(g.newest, Math.round(m * 1000));
    by.set(p, g);
  }
  const all = [...by.values()].sort((a, b) => b.bytes - a.bytes || b.count - a.count);
  return { bytes, count: mine.length, patterns: all.slice(0, max), more: Math.max(0, all.length - max), system };
}


/** The limit from a reading: the hard limit (or the soft one when only that is set), else /tmp itself. */
export function limitOf(raw: Pick<RawMeasure, 'quota' | 'quotaError' | 'fs'>): TempLimit | null {
  const q = raw.quota;
  const cap = q ? (q.hard || q.soft) : 0;
  if (q && cap > 0) return { source: 'quota', bytes: cap, used: q.used, percent: pct(q.used, cap), files: q.files, ...(q.fileHard ? { fileLimit: q.fileHard } : {}) };
  if (!raw.fs || !raw.fs.size) return null;
  const note = q ? 'There is no per-user limit on this space, so this is how full it is as a whole.' : `The per-user limit couldn't be read (${raw.quotaError ?? 'no quota on this space'}), so this is how full the space is as a whole.`;
  return { source: 'filesystem', bytes: raw.fs.size, used: raw.fs.used, percent: pct(raw.fs.used, raw.fs.size), note };
}
const pct = (used: number, of: number) => (of > 0 ? Math.round((used / of) * 1000) / 10 : 0);

export interface Attribution {
  /** The project folders CodeWorks knows. */
  projects: Array<{ name: string; path: string }>;
  /**
   * Sessions CodeWorks knows (on this box): their id, the project folder they were started in (null: not in a project),
   * the folders they ran in, and whether they are running (not ended).
   */
  sessions: Array<{ id: string; project: string | null; folders: string[]; running: boolean }>;
}

/** One project, or none when no project, or more than one (a slug can't tell "my_app" from "my-app"), fits. */
const onlyOne = <T,>(xs: T[]): T | null => (xs.length === 1 ? xs[0] : null);

/**
 * Whose a session folder is. A session CodeWorks knows: the project it was started in. Else its folder slug: a
 * project's own (its path's slug), a folder a known session ran in, or a hidden folder inside a project (slug + "--",
 * such as .claude/worktrees/…). Anything else (a folder beside a project whose slug only starts like it) is no
 * project's: a slug can't tell "~/projects/test-x" from "~/projects/test/x".
 */
export function projectOfSlug(slug: string, sessionId: string, a: Attribution): string | null {
  const known = a.sessions.find((s) => s.id === sessionId);
  if (known) return known.project;
  const exact = a.projects.filter((p) => slugOf(p.path) === slug);
  if (exact.length) return onlyOne(exact)?.path ?? null;
  const ran = [...new Set(a.sessions.filter((s) => s.project && s.folders.some((f) => slugOf(f) === slug)).map((s) => s.project as string))];
  if (ran.length) return onlyOne(ran);
  const inside = a.projects.filter((p) => slug.startsWith(`${slugOf(p.path)}--`));
  const longest = Math.max(0, ...inside.map((p) => slugOf(p.path).length));
  return onlyOne(inside.filter((p) => slugOf(p.path).length === longest))?.path ?? null;
}

/**
 * Sessions no other session and no button of CodeWorks' may send anything to: `desk`, the sessions machines run (the
 * profile's automatic folders and session name prefix, such as an always-on desk); `test`, CodeWorks' own test sessions.
 * Told from the view when CodeWorks knows the session, and from the name kept for it and the folder's slug either way. A
 * slug can't tell a folder from a sibling that starts the same, so one that merely starts like a desk's counts as a desk
 * (a button too few, never one too many). The test project's own slug counts exactly, or with a hidden folder inside it.
 */
export function handsOffOf(v: SessionView | undefined, id: string, slug: string, names: { nameOf(id: string): string | undefined }): 'desk' | 'test' | null {
  const p = profile();
  const prefix = p.automaticSessionPrefix;
  const words = [v?.name, v?.tmux, names.nameOf(id)];
  if (prefix && words.some((w) => w?.startsWith(prefix))) return 'desk';
  const inside = (dir: string | undefined, top: string) => !!dir && (dir === top || dir.startsWith(`${top}/`));
  const folders = v ? [v.cwd, launchFolder(v)] : [];
  if (p.automaticFolders.some((f) => folders.some((d) => inside(d, f)) || slug === slugOf(f) || slug.startsWith(`${slugOf(f)}-`))) return 'desk';
  if (v?.test || folders.some((d) => isTestFolder(d, v?.host))) return 'test';
  const test = slugOf(TEST_FOLDER);
  return !v && (slug === test || slug.startsWith(`${test}--`)) ? 'test' : null;
}

/** How long an ended session's folder must have been unchanged before Temp cleanup names it as removable. */
export const ENDED_DAYS = 3;

const ms = (s: number) => Math.round(s * 1000);
const item = ([p, b, n, m]: Row4): TempItem => ({ path: cleanName(p), bytes: b, files: n, newest: ms(m) });

/** The whole picture from a walk (and the limit read with it). */
export function summarize(raw: RawMeasure, a: Attribution, root: string, now: number): { state: TempState; items: Map<string, TempItem[]>; looseItems: TempItem[] } {
  const limit = limitOf(raw);
  const base = path.join(root, `claude-${raw.uid}`);
  const items = new Map<string, TempItem[]>();
  const running = new Set(a.sessions.filter((s) => s.running).map((s) => s.id));
  const sessions: TempSession[] = (raw.sessions ?? []).map(([slug, id, bytes, files, newest, rows]) => {
    items.set(id, rows.map(([p, b, n, m, inner]) => ({ ...item([p, b, n, m]), ...(inner.length ? { inside: inner.map(item).sort((x, y) => y.bytes - x.bytes) } : {}) }))
      .sort((x, y) => y.bytes - x.bytes).slice(0, MAX_ITEMS));
    return { id: cleanName(id, 80), slug: cleanName(slug, 200), project: projectOfSlug(slug, id, a), bytes, files, newest: ms(newest), ...(running.has(id) ? {} : { ended: true }) };
  }).sort((x, y) => y.bytes - x.bytes);
  const byProject = new Map<string, { path: string; name: string; bytes: number; sessions: number }>();
  for (const s of sessions) {
    if (!s.project) continue;
    const p = byProject.get(s.project) ?? { path: s.project, name: a.projects.find((x) => x.path === s.project)?.name ?? path.basename(s.project), bytes: 0, sessions: 0 };
    p.bytes += s.bytes; p.sessions++;
    byProject.set(s.project, p);
  }
  const top = raw.top ?? [];
  const { system, ...loose } = groupLoose(top, MAX_PATTERNS);
  const looseItems = top.filter(([n]) => !SYSTEM_ENTRY.test(n)).sort((x, y) => y[1] - x[1]).slice(0, MAX_ITEMS)
    .map(([n, b, f, m]) => ({ path: cleanName(path.join(root, n), 300), bytes: b, files: f, newest: ms(m) }));
  const shared = (raw.shared ?? []).reduce((acc, [, b, n]) => ({ bytes: acc.bytes + b, files: acc.files + n }), { bytes: 0, files: 0 });
  const seen = loose.bytes + system.bytes + shared.bytes + sessions.reduce((n, s) => n + s.bytes, 0);
  return {
    state: {
      at: now, walkedAt: now, walking: false, ...(raw.took !== undefined ? { took: Math.round(raw.took * 1000) } : {}), root, base, limit,
      seen, unseen: limit?.source === 'quota' ? Math.max(0, limit.used - seen) : 0,
      sessions, projects: [...byProject.values()].sort((x, y) => y.bytes - x.bytes), loose, system, shared,
    },
    items, looseItems,
  };
}

export interface TempSpaceOptions {
  root?: string;
  now?: () => number;
  /** Runs the measuring script (tests hand in their own). */
  measure?: (root: string, mode: 'quota' | 'walk') => Promise<RawMeasure>;
  attribution?: () => Attribution;
  /** The folders running Claude Code processes of this user work in (tests hand in their own). */
  liveFolders?: () => string[];
}

/** Runs PY_MEASURE at a lower priority; a failure says the script's own last line (not the long command). */
export function runMeasure(root: string, mode: 'quota' | 'walk'): Promise<RawMeasure> {
  return new Promise((resolve, reject) => {
    execFile('nice', ['-n', '10', 'python3', '-I', '-c', PY_MEASURE, root, mode, String(Math.ceil(MAX_ITEMS / 2))], { timeout: mode === 'walk' ? WALK_TIMEOUT_MS : 15_000, maxBuffer: 256 * 1024 * 1024, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8' } },
      (err, stdout, stderr) => {
        if (err) {
          const e = err as Error & { killed?: boolean; code?: unknown };
          const last = String(stderr ?? '').trim().split('\n').pop()?.trim();
          reject(new Error(e.killed ? 'it took too long and was stopped' : last ? last.slice(0, 200) : typeof e.code === 'string' ? `${e.code} (is python3 installed?)` : 'the measuring script failed'));
          return;
        }
        try { resolve(JSON.parse(stdout) as RawMeasure); } catch { reject(new Error("the measuring script's answer couldn't be read")); }
      });
  });
}

const errorOf = (s: Pick<TempState, 'limitError' | 'walkError'>) => [s.limitError, s.walkError].filter(Boolean).join(' ') || undefined;

export class TempSpace {
  state: TempState;
  private items = new Map<string, TempItem[]>();
  private looseItems: TempItem[] = [];
  private walkStarted = 0;
  /** When the limit was last read successfully (a failed read changes `at` too, but no limit came with it). */
  private limitAt = 0;
  private walkedPercent: number | null = null;
  private timers: NodeJS.Timeout[] = [];
  private lastSent = '';
  private readonly root: string;
  private readonly now: () => number;
  private readonly measure: NonNullable<TempSpaceOptions['measure']>;
  private readonly attribution: () => Attribution;
  private readonly liveFolders: () => string[];
  private walkP: Promise<void> | null = null;

  constructor(private ctx: Pick<Ctx, 'bus' | 'snapshot' | 'sessions' | 'settings'>, o: TempSpaceOptions = {}) {
    this.root = o.root ?? TEMP_ROOT;
    this.now = o.now ?? Date.now;
    this.measure = o.measure ?? runMeasure;
    this.attribution = o.attribution ?? (() => defaultAttribution(ctx));
    this.liveFolders = o.liveFolders ?? claudeFolders;
    this.state = {
      at: 0, walkedAt: 0, walking: false, root: this.root, base: path.join(this.root, `claude-${process.getuid?.() ?? 0}`), limit: null, seen: 0, unseen: 0,
      sessions: [], projects: [], loose: { bytes: 0, count: 0, patterns: [], more: 0 }, system: { bytes: 0, count: 0 }, shared: { bytes: 0, files: 0 },
    };
  }

  start(): void {
    if (this.timers.length) return;
    const t1 = setTimeout(() => { void this.walk(); }, FIRST_WALK_MS);
    const t2 = setInterval(() => { void this.readLimit(); }, QUOTA_EVERY_MS);
    const t3 = setInterval(() => { void this.walk(); }, WALK_EVERY_MS);
    for (const t of [t1, t2, t3]) { t.unref?.(); this.timers.push(t); }
    void this.readLimit();
  }

  stop(): void { for (const t of this.timers) clearTimeout(t); this.timers = []; }

  /** Read the limit only (cheap); walk again early when the space has filled fast since the last walk. */
  async readLimit(): Promise<void> {
    try {
      const raw = await this.measure(this.root, 'quota');
      const limit = limitOf(raw);
      const at = this.now();
      this.limitAt = at;
      const next = { ...this.state, at, limit, limitError: undefined, unseen: limit?.source === 'quota' && this.state.walkedAt ? Math.max(0, limit.used - this.state.seen) : this.state.unseen };
      this.state = { ...next, error: errorOf(next) };
      if (limit && this.walkedPercent !== null && limit.percent - this.walkedPercent >= SOON_POINTS && at - this.walkStarted >= SOON_GAP_MS) void this.walk();
    } catch (e) {
      const next = { ...this.state, at: this.now(), limitError: `Couldn't read how full ${this.root} is: ${(e as Error).message}` };
      this.state = { ...next, error: errorOf(next) };
    }
    this.publishLimit();
  }

  /** Walk the space (unless one is running, or started within WALK_MIN_GAP_MS). Resolves when it is done. */
  walk(force = false): Promise<void> {
    if (this.walkP) return this.walkP;
    if (!force && this.walkStarted && this.now() - this.walkStarted < WALK_MIN_GAP_MS) return Promise.resolve();
    const started = this.now();
    this.walkStarted = started;
    this.state = { ...this.state, walking: true };
    this.publish();
    this.walkP = (async () => {
      try {
        const raw = await this.measure(this.root, 'walk');
        const s = summarize(raw, this.attribution(), this.root, this.now());
        this.items = s.items;
        this.looseItems = s.looseItems;
        // A limit read while the walk ran is newer than the one the walk read as it began: it stays.
        const newer = this.limitAt > started && this.state.limit ? { at: this.state.at, limit: this.state.limit, unseen: this.state.limit.source === 'quota' ? Math.max(0, this.state.limit.used - s.state.seen) : 0 } : {};
        const next = { ...s.state, ...newer, limitError: this.state.limitError, walkError: undefined };
        this.state = { ...next, error: errorOf(next) };
        this.walkedPercent = s.state.limit?.percent ?? null;
      } catch (e) {
        const next = { ...this.state, walking: false, walkError: `Couldn't measure ${this.root}: ${(e as Error).message}` };
        this.state = { ...next, error: errorOf(next) };
      } finally {
        this.walkP = null;
      }
      this.publish();
    })();
    return this.walkP;
  }

  /**
   * One session's share with its biggest items, the sessions of its project (the project folder it was started in;
   * none: just itself), and which of those are ended sessions' folders unchanged for ENDED_DAYS: Temp cleanup's
   * removable ones. Worked out now, not at the last walk, and only on positive evidence: a session CodeWorks knows has
   * ended (its status is done), or one it doesn't know whose folder no running Claude Code process works in. An idle
   * session CodeWorks stopped listing (no terminal and quiet for a day, such as a desk that runs on its own) still has
   * its Claude Code running in that folder, so it is never offered.
   */
  detail(sessionId: string, project: string | null): TempDetail {
    const at = (x: TempSession): TempFolder => ({ ...x, folder: cleanName(path.join(this.state.base, x.slug, x.id), 300) });
    const s = this.state.sessions.find((x) => x.id === sessionId) ?? null;
    const mine = (project ? this.state.sessions.filter((x) => x.project === project) : s ? [s] : []).map(at);
    const old = this.now() - ENDED_DAYS * 86_400_000;
    const ended = this.endedTest();
    return {
      state: this.state,
      session: s ? { ...at(s), items: this.items.get(sessionId) ?? [] } : null,
      mine,
      removable: mine.filter((x) => x.id !== sessionId && x.newest < old && ended(x) && !handsOffOf(this.ctx.sessions.get(x.id), x.id, x.slug, this.ctx.sessions)),
      endedDays: ENDED_DAYS,
      looseItems: this.looseItems,
    };
  }

  /**
   * Whether a session folder's session has ended, as detail() takes it. The running Claude Code processes are read at most
   * once per test, and only if a session CodeWorks doesn't know comes up. A folder with a Claude Code in it can still hold
   * old ended sessions (each /clear leaves one, and a session CodeWorks has forgotten leaves one): it counts as ended when
   * every Claude Code working there is accounted for by a session CodeWorks runs in a pane. One more than that may be this
   * very session, running on its own: so it isn't called ended.
   */
  endedTest(): (x: Pick<TempSession, 'id' | 'slug'>) => boolean {
    let live: Map<string, number> | null = null;
    return (x) => {
      const v = this.ctx.sessions.get(x.id);
      if (v?.id === x.id) return v.status === 'done';
      if (!live) {
        live = new Map();
        for (const f of this.liveFolders()) { const k = slugOf(f); live.set(k, (live.get(k) ?? 0) + 1); }
      }
      const here = live.get(x.slug) ?? 0;
      if (!here) return true;
      // Only a session in its own pane, not failed, surely has a process there: a view with none behind it (a crash, an
      // external session that was killed) must not cancel out a live Claude Code.
      const known = this.ctx.sessions.list().filter((s) => !s.host && s.tmux && s.status !== 'done' && s.status !== 'failed' && slugOf(launchFolder(s) ?? '') === x.slug).length;
      return here <= known;
    };
  }

  /** The projects and sessions as they are now (the Temp space list reads them fresh, not from the last walk). */
  attributionNow(): Attribution { return this.attribution(); }

  /** Everything, to every window (after a walk, or when one starts). */
  private publish(): void {
    this.ctx.snapshot.tempSpace = this.state;
    const sig = JSON.stringify(this.state);
    if (sig !== this.lastSent) { this.lastSent = sig; this.ctx.bus.broadcast({ t: 'tempSpace', tempSpace: this.state }); }
  }

  /** The minute's limit reading only: a small message (the session lists change only with a walk). */
  private publishLimit(): void {
    this.ctx.snapshot.tempSpace = this.state;
    const { at, limit, unseen, limitError, error } = this.state;
    this.ctx.bus.broadcast({ t: 'tempLimit', tempLimit: { at, limit, unseen, limitError, error } });
  }
}

/** The projects and sessions CodeWorks knows, for projectOfSlug. */
export function defaultAttribution(ctx: Pick<Ctx, 'sessions' | 'settings'>): Attribution {
  const roots = scanRootsOf(ctx.settings.get());
  const projects = listProjectDirs(roots).map((p) => ({ name: p.name, path: realOr(p.path) }));
  const sessions = ctx.sessions.list().filter((v) => !v.host).map((v) => {
    const launch = launchFolder(v);
    const folders = [launch, v.cwd].filter((f): f is string => !!f);
    return { id: v.id, project: launch ? projectFolderOf(launch, roots)?.path ?? null : null, folders, running: v.status !== 'done' };
  });
  return { projects, sessions };
}
const realOr = (p: string) => { try { return fs.realpathSync(p); } catch { return p; } };

/**
 * The folders this user's running Claude Code processes work in, read from /proc (only reads: each process's command
 * name and working folder). A process whose folder can't be read is left out.
 */
export function claudeFolders(): string[] {
  const out: string[] = [];
  let pids: string[];
  try { pids = fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p)); } catch { return out; }
  const uid = process.getuid?.();
  for (const pid of pids) {
    try {
      if (uid !== undefined && fs.statSync(`/proc/${pid}`).uid !== uid) continue;
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
      if (!cmd.some((a) => path.basename(a) === 'claude' || /\/claude(-code)?\/cli\.js$/.test(a))) continue;
      out.push(fs.readlinkSync(`/proc/${pid}/cwd`));
    } catch { /* gone, or not ours */ }
  }
  return out;
}

const byCtx = new WeakMap<object, TempSpace>();
export function tempSpace(ctx: Pick<Ctx, 'bus' | 'snapshot' | 'sessions' | 'settings'>, o?: TempSpaceOptions): TempSpace {
  const had = byCtx.get(ctx);
  if (had) return had;
  const t = new TempSpace(ctx, o);
  byCtx.set(ctx, t);
  return t;
}
