import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Pin } from './types.js';

/**
 * The Mods window's store: downloads one exact version of a mod (a folder of a GitHub
 * repo at a commit) and freezes it on disk, read-only, under MODS_DIR/store/<key>. What comes from GitHub is untrusted
 * code, so every step here assumes the archive was made to do harm:
 *
 * - Only codeload.github.com, only a 40-hex commit (never a branch name, which could move), with a byte cap and a timeout.
 * - The archive is listed before anything is unpacked, and refused whole when anything under the wanted folder is a link,
 *   a device or a pipe, or anything in it has an absolute name or a '..' part (the classic ways an archive writes outside
 *   the folder it is unpacked into), or when the folder would unpack to more than the caps (a small archive can unpack
 *   to hundreds of gigabytes).
 * - Only the wanted folder is unpacked, with GNU tar's own guards on, and the result is walked again with lstat, so what
 *   is frozen is plain files and folders and nothing else.
 * - tar runs as a program with an argument list, never through a shell, in the C locale so its messages read the same.
 */

/** The download's size cap: past this, it is refused as too big. */
export const MAX_DOWNLOAD_BYTES = 300 * 1024 * 1024;
export const DOWNLOAD_TIMEOUT_MS = 120_000;
/** Caps on what the wanted folder unpacks to. */
export const MAX_FILES = 5000;
export const MAX_EXTRACTED_BYTES = 100 * 1024 * 1024;
/** tar's listing or unpacking taking longer than this is stopped (a 300 MB archive lists in well under a minute). */
const TAR_TIMEOUT_MS = 5 * 60_000;
/** The listing's text: a repo with 500,000 entries is still under this. */
const MAX_LISTING_BYTES = 128 * 1024 * 1024;
/** marketplace.json is a short list; anything past this is not one. */
const MAX_MARKETPLACE_BYTES = 1024 * 1024;

export const KEY_RE = /^[a-z0-9-]{1,40}-[0-9a-f]{12}-[0-9a-f]{8}$/;
const COMMIT_RE = /^[0-9a-f]{40}$/;
const REPO_PART_RE = /^[A-Za-z0-9_.-]{1,100}$/;
/** codeload's top folder is <name>-<commit>; anything else in that place is not what GitHub makes. */
const TOP_RE = /^[A-Za-z0-9_.-]{1,200}$/;

/** Throws, in plain words, when the pin isn't one exact version of a folder of a GitHub repo. */
export function checkPin(pin: Pin): void {
  if (!pin || typeof pin !== 'object') throw new Error('The mod has no version to download');
  const parts = typeof pin.repo === 'string' ? pin.repo.split('/') : [];
  if (parts.length !== 2 || parts.some((p) => !REPO_PART_RE.test(p) || p === '.' || p === '..')) {
    throw new Error(`"${String(pin.repo)}" isn't a GitHub repo name (owner/name)`);
  }
  if (typeof pin.commit !== 'string' || !COMMIT_RE.test(pin.commit)) {
    throw new Error('The mod\'s version isn\'t one exact commit (40 lower-case hex characters)');
  }
  if (typeof pin.path !== 'string' || pin.path.length === 0 || pin.path.length > 1000) throw new Error('The mod\'s folder in its repo is missing or too long');
  if (pin.path !== '.') {
    if (pin.path.includes('\\') || pin.path.includes('\0')) throw new Error(`"${pin.path}" isn't a folder path in the repo`);
    for (const seg of pin.path.split('/')) {
      if (seg === '' || seg === '.' || seg === '..') throw new Error(`"${pin.path}" isn't a folder path in the repo`);
    }
  }
}

interface RunResult { code: number | null; stdout: string; stderr: string; tooMuch: boolean; timedOut: boolean }

/** Runs a program with an argument list (no shell), collecting its output up to a cap; a timeout kills it. */
function run(bin: string, args: string[], o: { cwd?: string; timeoutMs: number; maxOut: number }): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd: o.cwd,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let tooMuch = false;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, o.timeoutMs);
    child.stdout.on('data', (b: Buffer) => {
      outBytes += b.length;
      if (outBytes > o.maxOut) { tooMuch = true; child.kill('SIGKILL'); return; }
      out.push(b);
    });
    child.stderr.on('data', (b: Buffer) => {
      // Only the start of the messages is kept: enough to say what went wrong.
      if (errBytes < 64 * 1024) { err.push(b); errBytes += b.length; }
    });
    child.on('error', (e) => { clearTimeout(timer); reject(new Error(`Could not run ${bin}: ${e.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out).toString('latin1'), stderr: Buffer.concat(err).toString('utf8'), tooMuch, timedOut });
    });
  });
}

/**
 * Turns a name as GNU tar's escape quoting prints it (latin1 text, one byte per char) back into the name's bytes, read
 * as UTF-8. Every byte that isn't printable ASCII is printed as \ooo, and a backslash as \\, so each entry is one line.
 */
function unescapeTarName(s: string): string {
  const bytes: number[] = [];
  const simple: Record<string, number> = { '\\': 92, n: 10, t: 9, a: 7, b: 8, f: 12, r: 13, v: 11, '?': 127, ' ': 32 };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '\\') { bytes.push(s.charCodeAt(i) & 0xff); continue; }
    const next = s[i + 1];
    if (next !== undefined && /[0-7]/.test(next)) {
      let j = i + 1;
      let v = 0;
      while (j < s.length && j < i + 4 && /[0-7]/.test(s[j])) { v = v * 8 + Number(s[j]); j++; }
      bytes.push(v & 0xff);
      i = j - 1;
    } else if (next !== undefined && next in simple) {
      bytes.push(simple[next]);
      i++;
    } else {
      bytes.push(92);
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

interface Entry { type: string; size: number; name: string; segs: string[] }

/** Lists the archive: each entry's type letter (as `ls -l` shows it), size and name, in archive order. */
async function listArchive(tar: string, tgz: string): Promise<Entry[]> {
  const common = ['--numeric-owner', '--quoting-style=escape'];
  // Two passes: the verbose one gives each entry's type and size, the plain one its name alone. Parsing the name out of
  // the verbose line is ambiguous (a file may be named "a -> b"); both list the same entries in the same order.
  const verbose = await run(tar, [...common, '-tvzf', tgz], { timeoutMs: TAR_TIMEOUT_MS, maxOut: MAX_LISTING_BYTES });
  const names = verbose.code === 0 && !verbose.tooMuch && !verbose.timedOut
    ? await run(tar, [...common, '-tzf', tgz], { timeoutMs: TAR_TIMEOUT_MS, maxOut: MAX_LISTING_BYTES })
    : verbose;
  for (const r of [verbose, names]) {
    if (r.tooMuch) throw new Error('The download has too many entries to check');
    if (r.timedOut) throw new Error('Listing the download took too long');
    if (r.code !== 0) throw new Error(`The download isn't an archive that can be read (${r.stderr.trim().split('\n')[0] || `tar ended with ${r.code}`})`);
  }
  // GNU tar says this when an entry's name starts with '/' or holds a '..' part (and then lists it anyway).
  if (/Removing leading/.test(verbose.stderr)) throw new Error('The download has an entry whose name points outside its folder, so it was refused');
  const vLines = verbose.stdout.split('\n').filter((l) => l !== '');
  const nLines = names.stdout.split('\n').filter((l) => l !== '');
  if (vLines.length !== nLines.length) throw new Error('The download\'s listing didn\'t read the same twice, so it was refused');
  return vLines.map((line, i) => {
    const m = /^(\S)\S*\s+\S+\s+(\S+)\s/.exec(line);
    if (!m) throw new Error('The download\'s listing couldn\'t be read, so it was refused');
    const name = unescapeTarName(nLines[i]);
    return { type: m[1], size: /^\d+$/.test(m[2]) ? Number(m[2]) : 0, name, segs: name.split('/').filter((s) => s !== '' && s !== '.') };
  });
}

/** Writes the response body to `file`, refusing it past maxBytes. */
async function saveBody(res: Response, file: string, maxBytes: number): Promise<number> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`The download is too big (over ${Math.round(maxBytes / 1024 / 1024)} MB)`);
  }
  if (!res.body) throw new Error('GitHub sent an empty answer');
  const fd = fs.openSync(file, 'wx', 0o600);
  let total = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`The download is too big (over ${Math.round(maxBytes / 1024 / 1024)} MB)`);
      }
      let off = 0;
      while (off < value.byteLength) off += fs.writeSync(fd, value, off, value.byteLength - off);
    }
  } finally {
    fs.closeSync(fd);
  }
  return total;
}

interface WalkItem { abs: string; rel: string; dir: boolean; size: number }

/**
 * Every entry under dir (not dir itself), parents before children, never following a link; throws on anything that
 * isn't a plain file or folder. `onDir` runs on each folder before it is read (to make it readable).
 */
function walk(dir: string, o: { onDir?: (abs: string) => void; maxFiles?: number; maxBytes?: number } = {}): WalkItem[] {
  const items: WalkItem[] = [];
  let files = 0;
  let bytes = 0;
  const visit = (abs: string, rel: string) => {
    o.onDir?.(abs);
    for (const name of fs.readdirSync(abs)) {
      const a = path.join(abs, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = fs.lstatSync(a);
      if (st.isDirectory()) {
        items.push({ abs: a, rel: r, dir: true, size: 0 });
        visit(a, r);
      } else if (st.isFile()) {
        files++;
        bytes += st.size;
        if ((o.maxFiles !== undefined && files > o.maxFiles) || (o.maxBytes !== undefined && bytes > o.maxBytes)) {
          throw new Error(`The mod's folder is too big (over ${o.maxFiles} files or ${Math.round((o.maxBytes ?? 0) / 1024 / 1024)} MB)`);
        }
        items.push({ abs: a, rel: r, dir: false, size: st.size });
      } else {
        throw new Error(`"${r}" in the mod's folder is a link or a special file, not a plain file or folder`);
      }
    }
  };
  visit(dir, '');
  return items;
}

/**
 * Downloads pin (repo at commit, folder path) from codeload.github.com into workDir and unpacks only that folder to
 * workDir/x, with the folder's files directly inside. Returns workDir/x. Throws, in plain words, on anything unsafe.
 */
export async function downloadPinned(pin: Pin, workDir: string, o: { fetch?: typeof fetch; maxBytes?: number; tar?: string } = {}): Promise<string> {
  checkPin(pin);
  const doFetch = o.fetch ?? fetch;
  const maxBytes = o.maxBytes ?? MAX_DOWNLOAD_BYTES;
  const tar = o.tar ?? 'tar';
  const [owner, name] = pin.repo.split('/');
  const url = `https://codeload.github.com/${owner}/${name}/tar.gz/${pin.commit}`;
  fs.mkdirSync(workDir, { recursive: true, mode: 0o700 });
  const tgz = path.join(workDir, 'src.tar.gz');
  const x = path.join(workDir, 'x');
  if (fs.existsSync(x)) throw new Error('This job\'s folder already holds an unpacked copy');
  const what = `${pin.repo} at ${pin.commit.slice(0, 12)}`;
  let extracted = false;
  try {
    fs.rmSync(tgz, { force: true });
    let res: Response;
    try {
      // codeload answers the archive directly: a redirect is refused outright, never followed.
      res = await doFetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS), redirect: 'error' });
    } catch (e) {
      const err = e as Error;
      if (err.name === 'TimeoutError' || err.name === 'AbortError') throw new Error(`The download of ${what} took longer than ${DOWNLOAD_TIMEOUT_MS / 1000} seconds`, { cause: e });
      throw new Error(`GitHub couldn't be reached for ${what}: ${err.message}`, { cause: e });
    }
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`GitHub answered ${res.status} for ${what}`);
    }
    // Belt and braces (redirect 'error' already refuses one): an answer from anywhere but codeload isn't GitHub's archive.
    // An empty res.url (a stand-in fetch) counts as the address asked for only when nothing was redirected.
    let host: string | null = null;
    try { host = new URL(res.url || (res.redirected ? '' : url)).host; } catch { host = null; }
    if (res.redirected || host !== 'codeload.github.com') {
      await res.body?.cancel().catch(() => {});
      throw new Error(`The download of ${what} was sent somewhere other than GitHub`);
    }
    try {
      await saveBody(res, tgz, maxBytes);
    } catch (e) {
      const err = e as Error;
      if (err.name === 'TimeoutError' || err.name === 'AbortError') throw new Error(`The download of ${what} took longer than ${DOWNLOAD_TIMEOUT_MS / 1000} seconds`, { cause: e });
      throw err;
    }

    const entries = await listArchive(tar, tgz);
    if (entries.length === 0) throw new Error('The download is empty');
    for (const e of entries) {
      if (e.name.startsWith('/') || e.segs.includes('..')) throw new Error('The download has an entry whose name points outside its folder, so it was refused');
    }
    const tops = new Set(entries.map((e) => e.segs[0] ?? ''));
    const top = [...tops][0];
    if (tops.size !== 1 || !TOP_RE.test(top) || top === '.' || top === '..') throw new Error('The download isn\'t laid out the way GitHub makes them (one top folder), so it was refused');

    const want = pin.path === '.' ? [top] : [top, ...pin.path.split('/')];
    const isUnder = (e: Entry) => e.segs.length >= want.length && want.every((s, i) => e.segs[i] === s);
    const under = entries.filter(isUnder);
    if (!under.some((e) => e.segs.length > want.length)) throw new Error('That folder isn\'t in the download');
    let files = 0;
    let bytes = 0;
    for (const e of under) {
      const rel = e.segs.slice(want.length).join('/') || '(the folder itself)';
      if (e.type === 'l') throw new Error(`"${rel}" is a link (symlink), which mods may not contain, so the download was refused`);
      if (e.type === 'h') throw new Error(`"${rel}" is a hard link, which mods may not contain, so the download was refused`);
      if (e.type === 'c' || e.type === 'b') throw new Error(`"${rel}" is a device, which mods may not contain, so the download was refused`);
      if (e.type === 'p') throw new Error(`"${rel}" is a pipe (fifo), which mods may not contain, so the download was refused`);
      if (e.segs.length === want.length && e.type !== 'd') throw new Error('That path is a file, not a folder');
      if (e.type !== '-' && e.type !== 'd') throw new Error(`"${rel}" is not a plain file or folder, so the download was refused`);
      if (e.type === '-') {
        files++;
        bytes += e.size;
      }
    }
    if (files > MAX_FILES || bytes > MAX_EXTRACTED_BYTES) {
      throw new Error(`The mod's folder is too big (${files} files, ${Math.round(bytes / 1024 / 1024)} MB; the most is ${MAX_FILES} files and ${MAX_EXTRACTED_BYTES / 1024 / 1024} MB)`);
    }

    fs.mkdirSync(x, { mode: 0o700 });
    extracted = true;
    const member = want.join('/');
    const r = await run(tar, [
      '-xzf', tgz, '-C', x,
      '--no-same-owner', '--no-same-permissions', '--no-overwrite-dir',
      `--strip-components=${want.length}`, '--no-wildcards', '--anchored',
      '--', member,
    ], { timeoutMs: TAR_TIMEOUT_MS, maxOut: 1024 * 1024 });
    if (r.timedOut) throw new Error('Unpacking the download took too long');
    if (r.code !== 0) throw new Error(`The download couldn't be unpacked (${r.stderr.trim().split('\n')[0] || `tar ended with ${r.code}`})`);

    // The archive's own modes are kept only as far as the umask allows; a folder it marks unreadable would stop the
    // walk, the fingerprint and the job's clean-up, so every folder and file is made readable and writable by us here.
    // (freeze sets the final read-only modes.)
    const items = walk(x, { onDir: (d) => fs.chmodSync(d, 0o755), maxFiles: MAX_FILES, maxBytes: MAX_EXTRACTED_BYTES });
    // A file the archive marks runnable stays runnable (a plugin's hook scripts are run directly by Claude Code).
    for (const it of items) if (!it.dir) fs.chmodSync(it.abs, (fs.statSync(it.abs).mode & 0o111) ? 0o755 : 0o644);
    return x;
  } catch (e) {
    if (extracted) removeTree(x);
    throw e;
  } finally {
    fs.rmSync(tgz, { force: true });
  }
}

/** GitHub's API calls for commitOnRepo: each one's time limit, and the most of its answer that is read. */
export const GITHUB_API_TIMEOUT_MS = 20_000;
const MAX_API_BYTES = 8 * 1024 * 1024;

/**
 * A branch name that is safe to put in a GitHub compare address and can only mean a branch of that same repo: plain
 * characters, no '..', no 'owner:branch' (which names another repo, such as a fork), not 'refs/...' or 'pull/...', and not
 * all hex (GitHub would read that as a commit).
 */
export function isSafeBranch(b: unknown): b is string {
  if (typeof b !== 'string' || b.length === 0 || b.length > 200) return false;
  if (!/^[A-Za-z0-9._/-]+$/.test(b)) return false;
  if (b.includes('..') || b.includes('//') || b.startsWith('/') || b.endsWith('/') || b.startsWith('-') || b.startsWith('.') || b.endsWith('.') || b.endsWith('.lock')) return false;
  if (/^(refs|pull|heads|tags|remotes)\//i.test(b) || /^head$/i.test(b)) return false;
  if (/^[0-9a-f]{4,40}$/i.test(b)) return false;
  return true;
}

/** Reads a JSON answer up to a cap; null when it isn't JSON or is too big. */
async function readJson(res: Response, cap: number): Promise<unknown> {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return null; }
}

/** What GitHub's answer means, in a few words: '403: rate limited', '404: not found', ... */
function apiStatusWords(res: Response): string {
  const remaining = res.headers.get('x-ratelimit-remaining');
  if (res.status === 429 || (res.status === 403 && (remaining === '0' || res.headers.has('retry-after')))) return `${res.status}: rate limited`;
  const words: Record<number, string> = { 301: 'the repo has moved', 302: 'the repo has moved', 401: 'not allowed', 403: 'not allowed', 404: 'not found', 409: 'the repo is empty', 422: "it doesn't know that version", 500: 'its own error', 502: 'its own error', 503: 'not available right now' };
  return `${res.status}: ${words[res.status] ?? 'an unexpected answer'}`;
}

/**
 * Confirms that pin.commit is part of the repo's own history, before anything is downloaded: GitHub serves a commit that
 * was pushed only to a fork under the original repo's name too (forks share their objects), so a list naming a commit
 * could otherwise make someone else's code look like the repo's. "Part of its history" here is: the commit is the default
 * branch's head or one of its ancestors (GitHub's compare of <branch>...<commit> says 'identical' or 'behind').
 *
 * branch: the default branch when already known (it must pass isSafeBranch); else GitHub's repo answer gives it.
 * No token is sent; each call has 20 s. Never throws: ok false carries the reason in plain words.
 */
export async function commitOnRepo(pin: Pin, o: { fetch?: typeof fetch; branch?: string | null } = {}): Promise<{ ok: true } | { ok: false; why: string }> {
  try { checkPin(pin); } catch (e) { return { ok: false, why: (e as Error).message }; }
  const doFetch = o.fetch ?? fetch;
  const [owner, name] = pin.repo.split('/');
  const base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const cant = (why: string) => ({ ok: false as const, why: `Couldn't confirm that this version is part of ${pin.repo}'s own history (${why}). Try again later.` });
  const get = async (url: string): Promise<{ res: Response } | { why: string }> => {
    try {
      const res = await doFetch(url, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'CodeWorks' },
        redirect: 'error',
        signal: AbortSignal.timeout(GITHUB_API_TIMEOUT_MS),
      });
      return { res };
    } catch (e) {
      const err = e as Error;
      if (err.name === 'TimeoutError' || err.name === 'AbortError') return { why: `GitHub didn't answer within ${GITHUB_API_TIMEOUT_MS / 1000} seconds` };
      return { why: `GitHub couldn't be reached: ${String(err.message || err).slice(0, 200)}` };
    }
  };

  let branch: string;
  if (o.branch !== undefined && o.branch !== null) {
    if (!isSafeBranch(o.branch)) return { ok: false, why: `"${String(o.branch).slice(0, 100)}" isn't a branch name CodeWorks can check ${pin.repo} against, so this version wasn't downloaded` };
    branch = o.branch;
  } else {
    const r = await get(base);
    if ('why' in r) return cant(r.why);
    if (r.res.status !== 200) { await r.res.body?.cancel().catch(() => {}); return cant(`GitHub answered ${apiStatusWords(r.res)}`); }
    const repo = await readJson(r.res, MAX_API_BYTES);
    const b = repo && typeof repo === 'object' ? (repo as { default_branch?: unknown }).default_branch : undefined;
    if (!isSafeBranch(b)) return cant("GitHub's answer didn't name the repo's main branch");
    branch = b;
  }

  const r = await get(`${base}/compare/${branch.split('/').map(encodeURIComponent).join('/')}...${pin.commit}?per_page=1`);
  if ('why' in r) return cant(r.why);
  if (r.res.status !== 200) { await r.res.body?.cancel().catch(() => {}); return cant(`GitHub answered ${apiStatusWords(r.res)}`); }
  const cmp = await readJson(r.res, MAX_API_BYTES);
  const status = cmp && typeof cmp === 'object' ? (cmp as { status?: unknown }).status : undefined;
  const mergeBase = cmp && typeof cmp === 'object' ? (cmp as { merge_base_commit?: { sha?: unknown } }).merge_base_commit?.sha : undefined;
  if (status === 'behind' || status === 'identical') {
    // Behind or identical means the commit is its own merge base with the branch; anything else is not what was asked.
    if (typeof mergeBase === 'string' && mergeBase.toLowerCase() === pin.commit) return { ok: true };
    return cant("GitHub's answer didn't add up");
  }
  if (status === 'ahead' || status === 'diverged') {
    return {
      ok: false,
      why: `This version (${pin.commit.slice(0, 12)}) isn't on ${pin.repo}'s ${branch} branch, so CodeWorks can't confirm it is the repo's own code (GitHub also serves versions that exist only in someone else's copy of a repo). It wasn't downloaded.`,
    };
  }
  return cant("GitHub's answer didn't say how the version and the branch relate");
}

/** Removes a folder we made, giving every folder in it write permission first (a frozen one has none). */
function removeTree(dir: string): void {
  try {
    const chmodDirs = (d: string) => {
      fs.chmodSync(d, 0o755);
      for (const name of fs.readdirSync(d)) {
        const a = path.join(d, name);
        if (fs.lstatSync(a).isDirectory()) chmodDirs(a);
      }
    };
    chmodDirs(dir);
  } catch { /* what can't be made writable, rm reports below */ }
  fs.rmSync(dir, { recursive: true, force: true });
}

const isFile = (p: string) => { try { return fs.lstatSync(p).isFile(); } catch { return false; } };
const isDir = (p: string) => { try { return fs.lstatSync(p).isDirectory(); } catch { return false; } };

/**
 * Where the Claude Code plugin's root is inside dir (the frozen folder): '' for dir itself, else a relative path with '/'.
 * A marketplace.json listing exactly one plugin points at it; its source must stay inside dir.
 */
export function findPluginRoot(dir: string): { rootRel: string } | { error: string } {
  if (isFile(path.join(dir, '.claude-plugin', 'plugin.json'))) return { rootRel: '' };
  const market = path.join(dir, '.claude-plugin', 'marketplace.json');
  if (isFile(market)) {
    let data: unknown = null;
    try {
      if (fs.statSync(market).size <= MAX_MARKETPLACE_BYTES) data = JSON.parse(fs.readFileSync(market, 'utf8'));
    } catch { data = null; }
    const plugins = data && typeof data === 'object' ? (data as { plugins?: unknown }).plugins : undefined;
    if (Array.isArray(plugins) && plugins.length === 1) {
      const source = (plugins[0] as { source?: unknown } | null)?.source;
      if (typeof source === 'string' && source !== '') {
        if (path.isAbsolute(source) || source.includes('\\') || source.includes('\0')) return { error: 'The marketplace\'s plugin points outside the mod\'s folder' };
        const realDir = fs.realpathSync(dir);
        let real: string;
        try { real = fs.realpathSync(path.resolve(dir, source)); } catch { real = ''; }
        if (!real) {
          // Missing: refuse an escape even when the target isn't there, else fall through to the other ways below.
          const lexical = path.resolve(realDir, source);
          if (lexical !== realDir && !lexical.startsWith(realDir + path.sep)) return { error: 'The marketplace\'s plugin points outside the mod\'s folder' };
        } else if (real !== realDir && !real.startsWith(realDir + path.sep)) {
          return { error: 'The marketplace\'s plugin points outside the mod\'s folder' };
        } else if (isFile(path.join(real, '.claude-plugin', 'plugin.json')) || isDir(path.join(real, 'hooks'))) {
          return { rootRel: path.relative(realDir, real).split(path.sep).join('/') };
        }
      }
    }
  }
  if (isDir(path.join(dir, 'hooks')) || isFile(path.join(dir, 'register.ts')) || isFile(path.join(dir, 'register.tsx'))) return { rootRel: '' };
  return { error: 'No Claude Code plugin was found in the mod\'s folder (no .claude-plugin/plugin.json, marketplace entry, hooks folder or register.ts)' };
}

/** sha256 of a file's content, read in pieces (no size limit needed: the store's caps bound it). */
function hashFile(file: string): string {
  const h = createHash('sha256');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

/**
 * A folder's fingerprint: sha256 over the lines "<relpath>\0<sha256 of content>\n" of every plain file, sorted by the
 * path's bytes. Launch compares it with the one recorded at freeze, so a frozen mod whose files changed is refused.
 */
export function fingerprint(dir: string): { hash: string; files: number; bytes: number } {
  const files = walk(dir).filter((i) => !i.dir);
  files.sort((a, b) => Buffer.compare(Buffer.from(a.rel, 'utf8'), Buffer.from(b.rel, 'utf8')));
  const h = createHash('sha256');
  let bytes = 0;
  for (const f of files) {
    h.update(`${f.rel}\0${hashFile(f.abs)}\n`, 'utf8');
    bytes += f.size;
  }
  return { hash: h.digest('hex'), files: files.length, bytes };
}

/**
 * Moves the staged folder into storeDir/key and makes it read-only (files 0444, folders 0555). Returns the new path.
 */
export function freeze(staged: string, storeDir: string, key: string): string {
  if (!KEY_RE.test(key)) throw new Error(`"${key}" isn't a mod key`);
  // Checked before the move, so nothing that isn't plain files and folders ever lands in the store.
  walk(staged);
  fs.mkdirSync(storeDir, { recursive: true, mode: 0o700 });
  const target = path.join(storeDir, key);
  let exists = true;
  try { fs.lstatSync(target); } catch { exists = false; }
  if (exists) throw new Error(`The store already holds ${key}`);
  try {
    fs.renameSync(staged, target);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    // Another filesystem: copy, then remove the staged copy.
    fs.cpSync(staged, target, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
    removeTree(staged);
  }
  const items = walk(target);
  // Read-only; a runnable file (a hook script) stays runnable, but no one can write it.
  for (const it of items) if (!it.dir) fs.chmodSync(it.abs, (fs.statSync(it.abs).mode & 0o111) ? 0o555 : 0o444);
  // Folders last, deepest first, the frozen folder itself at the very end.
  const dirs = items.filter((i) => i.dir).sort((a, b) => b.rel.split('/').length - a.rel.split('/').length);
  for (const d of dirs) fs.chmodSync(d.abs, 0o555);
  fs.chmodSync(target, 0o555);
  return target;
}

/** Removes storeDir/key (a frozen mod). Missing: nothing to do. Refuses a bad key, a link, or anything outside storeDir. */
export function removeFrozen(storeDir: string, key: string): void {
  if (!KEY_RE.test(key)) throw new Error(`"${key}" isn't a mod key`);
  const base = path.resolve(storeDir);
  const target = path.resolve(base, key);
  if (path.dirname(target) !== base) throw new Error('That isn\'t a folder in the store');
  let st: fs.Stats;
  try { st = fs.lstatSync(target); } catch { return; }
  if (st.isSymbolicLink()) throw new Error(`${key} in the store is a link, so it wasn't removed`);
  if (!st.isDirectory()) throw new Error(`${key} in the store isn't a folder, so it wasn't removed`);
  removeTree(target);
}

/** The store's name for a frozen mod: `<slug(name)>-<commit[0:12]>-<sha256(repo:path)[0:8]>` (matches KEY_RE). */
export function modKey(name: string, pin: Pin): string {
  checkPin(pin);
  let slug = String(name ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  slug = slug.slice(0, 40).replace(/-+$/, '');
  if (!slug) slug = 'mod';
  const where = createHash('sha256').update(`${pin.repo}:${pin.path}`, 'utf8').digest('hex').slice(0, 8);
  return `${slug}-${pin.commit.slice(0, 12)}-${where}`;
}
