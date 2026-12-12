import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns/promises';
import net from 'node:net';
import { promisify } from 'node:util';
import { DATA_DIR, STATE_DIR } from '../../config.js';
import { FolderProbe, lockedSentence } from '../../lib/folderSafety.js';
import { SAFE_GIT } from '../../services/projects.js';
import { COURSE_LIMITS } from './assumptions.js';
import { COURSE_FILE, ASSIGNMENT_FILE, wanted } from './format.js';
import { makeScratch as makeTempScratch } from '../../lib/tmpSweep.js';

const run = promisify(execFile);

/**
 * Reading a course repository. The repository is fetched into a scratch folder and its files are read straight out of
 * git's object store (ls-tree and cat-file): nothing is checked out, so no filter, hook, link or file mode of the repository
 * ever runs or lands on the disk. Only `course.json` and the files of the assignments asked for are read. No credential is
 * used or kept (assumptions.ts): an https address of a public repository, or a git folder on this server.
 */

export interface Fetched {
  /** The exact commit read (40 hex). */
  commit: string;
  /** Path from the repository's top to text, for the wanted files. */
  files: Record<string, string>;
  /** Wanted paths that are not text (a picture or archive in starter/): left out. */
  binary: string[];
  problems: string[];
}

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const COMMIT = /^[0-9a-f]{40}$/;

/** Why this is not a source CodeWorks reads a course from, or the normalised source. */
export function sourceProblem(src: unknown): { kind: 'https'; url: string } | { kind: 'folder'; folder: string } | string {
  if (typeof src !== 'string' || !src.trim()) return 'Give the course repository\'s address (https://...) or a git folder on this server';
  const s = src.trim();
  if (s.length > 300 || /[\u0000- \u007f]/.test(s)) return 'The address is up to 300 characters with no spaces or control characters';
  if (s.startsWith('/')) {
    let real: string;
    try { real = fs.realpathSync(s); } catch { return 'That folder is not on this server'; }
    const locked = new FolderProbe().lockedWhy(real);
    if (locked) return lockedSentence(locked);
    let st: fs.Stats;
    try { st = fs.statSync(real); } catch { return 'That folder is not on this server'; }
    if (!st.isDirectory()) return 'That is not a folder';
    return { kind: 'folder', folder: real };
  }
  let u: URL;
  try { u = new URL(s); } catch { return 'That is not an https address or a folder path'; }
  if (u.protocol !== 'https:') return 'Only an https address is read (no ssh, git, http or file addresses)';
  if (u.username || u.password) return 'The address holds a login. Course kit uses no login: use a public repository';
  if (u.port && u.port !== '443') return 'The address uses a port other than 443';
  const h = u.hostname.toLowerCase();
  if (!h.includes('.') || /^[0-9.]+$/.test(h) || h.includes(':') || h.startsWith('[') || /(^|\.)(localhost|local|internal|localdomain|lan|home|corp)$/.test(h)) return 'The address must name a public website, not an IP address or a name on a private network';
  if (u.hash || u.search) return 'The address has a query or # part; give the plain repository address';
  return { kind: 'https', url: `https://${h}${u.pathname}` };
}

/** Is this IP address one a course must never be fetched from: private, loopback, link-local, carrier-grade NAT (100.64/10), multicast, reserved? */
export function privateAddress(ip: string): boolean {
  const v4 = (a: number[]): boolean =>
    a[0] === 0 || a[0] === 10 || a[0] === 127 || (a[0] === 100 && a[1] >= 64 && a[1] <= 127) || (a[0] === 169 && a[1] === 254) || (a[0] === 172 && a[1] >= 16 && a[1] <= 31)
    || (a[0] === 192 && a[1] === 168) || (a[0] === 192 && a[1] === 0 && a[2] === 0) || (a[0] === 198 && (a[1] === 18 || a[1] === 19)) || a[0] >= 224;
  if (net.isIPv4(ip)) return v4(ip.split('.').map(Number));
  if (!net.isIPv6(ip)) return true;
  const low = ip.toLowerCase();
  const mapped = /^(?:::ffff:|::)(\d+\.\d+\.\d+\.\d+)$/.exec(low);
  if (mapped) return v4(mapped[1].split('.').map(Number));
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(low);
  if (hex) { const n = (parseInt(hex[1], 16) << 16) | parseInt(hex[2], 16); return v4([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]); }
  return low === '::' || low === '::1' || /^f[cd]/.test(low) || /^fe[89ab]/.test(low) || low.startsWith('ff') || low.startsWith('64:ff9b') || low.startsWith('2001:db8') || low.startsWith('100:');
}
const BAD_SUFFIX = /(^|\.)(ts\.net|nip\.io|sslip\.io|xip\.io|localtest\.me|lvh\.me|traefik\.me)$/;

/** Resolve the host ourselves and refuse unless every address is public; returns the address to pin the fetch to. */
export async function publicAddress(host: string): Promise<string> {
  const h = host.toLowerCase().replace(/\.+$/, '');
  if (!h || BAD_SUFFIX.test(h)) throw bad(400, 'The address names a private network or a name that points to an address you choose; use the repository\'s own public address');
  let found: Array<{ address: string }>;
  try { found = await dns.lookup(h, { all: true }); } catch { throw bad(502, 'That address could not be found'); }
  if (!found.length || found.some((f) => privateAddress(f.address))) throw bad(400, 'That address points to a private, loopback or link-local address, so it is not read');
  return found[0].address;
}

/** One spelling of a course source for keys: the real folder, or the https address without a trailing / or .git. The same course typed two ways is one course. */
export function normaliseSource(raw: unknown): string {
  const s = sourceProblem(raw);
  if (typeof s === 'string') return typeof raw === 'string' ? raw.trim() : '';
  if (s.kind === 'folder') return s.folder;
  return s.url.replace(/\/+$/, '').replace(/\.git$/i, '').replace(/\/+$/, '').toLowerCase();
}

let inFlight = 0;

/** Scratch folder in the OS temp folder, never under CodeWorks' data or state folders. */
function makeScratch(): string {
  const dir = makeTempScratch('cw-course-');
  const real = fs.realpathSync(dir);
  for (const root of [DATA_DIR, STATE_DIR].filter(Boolean)) {
    const r = fs.existsSync(root) ? fs.realpathSync(root) : path.resolve(root);
    if (real === r || real.startsWith(r + path.sep)) { fs.rmSync(dir, { recursive: true, force: true }); throw bad(500, "The temporary folder is inside CodeWorks' own data folders, so a course is not read"); }
  }
  return real;
}

/** The scrubbed environment git runs with: nothing of CodeWorks', no login helper, no system or user git config. */
function gitEnv(scratch: string, protocol: 'https' | 'file'): Record<string, string> {
  return {
    PATH: '/usr/local/bin:/usr/bin:/bin', HOME: scratch, LANG: 'C.UTF-8', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '/bin/false', SSH_ASKPASS: '/bin/false',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: protocol, GIT_OPTIONAL_LOCKS: '0',
  };
}

async function git(dir: string, protocol: 'https' | 'file', args: string[], timeoutMs: number, capped = false): Promise<string> {
  // A size cap on what the fetch may write (prlimit --fsize): a course that is a huge repository stops, it does not fill the disk.
  const cmd = capped ? ['prlimit', `--fsize=${COURSE_LIMITS.fetchBytes}`, '--', 'git'] : ['git'];
  const { stdout } = await run(cmd[0], [...cmd.slice(1), ...SAFE_GIT, '-c', 'credential.helper=', '-c', 'protocol.version=2', '-C', dir, ...args], { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: gitEnv(dir, protocol) });
  return stdout;
}

const firstLine = (e: unknown) => (((e as { stderr?: string }).stderr ?? '') || (e as Error).message).trim().split('\n').filter(Boolean).slice(-1)[0]?.slice(0, 200) ?? 'unknown error';

/** Reads blobs from the scratch repository with one `git cat-file --batch` process. */
export function readBlobs(dir: string, oids: string[], sizes: number[]): Promise<Buffer[]> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...SAFE_GIT, '-C', dir, 'cat-file', '--batch'], { env: gitEnv(dir, 'file'), stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(bad(504, 'Reading the course took too long')); }, 30_000);
    child.stdout.on('data', (b: Buffer) => chunks.push(b));
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', () => {
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      const out: Buffer[] = [];
      let at = 0;
      for (let i = 0; i < oids.length; i++) {
        const nl = buf.indexOf(0x0a, at);
        if (nl < 0) return reject(bad(500, 'git answered with something unexpected'));
        const head = buf.subarray(at, nl).toString('utf8').split(' ');
        const size = Number(head[2]);
        if (head[1] !== 'blob' || !Number.isSafeInteger(size) || size !== sizes[i]) return reject(bad(500, 'git answered with something unexpected'));
        out.push(buf.subarray(nl + 1, nl + 1 + size));
        at = nl + 1 + size + 1;
      }
      resolve(out);
    });
    child.stdin.end(oids.map((o) => `${o}\n`).join(''));
  });
}

/**
 * Fetch the repository at `source` (HEAD, or exactly `commit`) and read `course.json` and the files of the assignments for which
 * `assignments` is true (all of their wanted files; for a list, pass `listOnly` to read just each assignment.json).
 */
export async function fetchCourse(source: unknown, opts: { commit?: string; assignment?: string; listOnly?: boolean } = {}): Promise<Fetched> {
  const src = sourceProblem(source);
  if (typeof src === 'string') throw bad(400, src);
  if (opts.commit !== undefined && !COMMIT.test(opts.commit)) throw bad(400, 'The commit must be the full 40-character id');
  if (inFlight >= COURSE_LIMITS.fetchesAtOnce) throw bad(429, 'Two courses are being read already. Try again in a moment.');
  inFlight++;
  let scratch: string | null = null;
  try {
    scratch = makeScratch();
    const protocol = src.kind === 'https' ? 'https' : 'file';
    const remote = src.kind === 'https' ? src.url : `file://${src.folder}`;
    await git(scratch, 'file', ['init', '-q'], 15_000);
    // The host is resolved here, refused unless every address is public, and the fetch is pinned to the address checked.
    const pin: string[] = [];
    if (src.kind === 'https') { const host = new URL(src.url).hostname; pin.push('-c', `http.curloptResolve=${host}:443:${await publicAddress(host)}`); }
    try {
      await git(scratch, protocol, [...pin, '-c', 'http.followRedirects=false', 'fetch', '-q', '--no-tags', '--no-recurse-submodules', '--depth', '1', '--', remote, opts.commit ?? 'HEAD'], COURSE_LIMITS.fetchSeconds * 1000, true);
    } catch (e) { throw bad(502, `The course could not be read from there (${firstLine(e)})`); }
    const commit = (await git(scratch, 'file', ['rev-parse', 'FETCH_HEAD^{commit}'], 10_000)).trim();
    if (!COMMIT.test(commit) || (opts.commit && commit !== opts.commit)) throw bad(409, 'The repository does not hold that commit');
    const listing = await git(scratch, 'file', ['ls-tree', '-r', '-z', '-l', commit], 30_000);
    const entries = listing.split('\0').filter(Boolean);
    const out: Fetched = { commit, files: Object.create(null) as Record<string, string>, binary: [], problems: [] };
    if (entries.length > COURSE_LIMITS.treeEntries) throw bad(413, `The repository has more than ${COURSE_LIMITS.treeEntries} files`);
    const pick: Array<{ rel: string; oid: string; size: number }> = [];
    let total = 0;
    for (const e of entries) {
      const tab = e.indexOf('\t');
      const [mode, type, oid, size] = e.slice(0, tab).split(/\s+/);
      const p = e.slice(tab + 1);
      const first = p.split('/')[0];
      let want = false;
      if (p === COURSE_FILE) want = true;
      else if (first && !first.startsWith('.') && p.includes('/') && (!opts.assignment || first === opts.assignment)) {
        const rel = p.slice(first.length + 1);
        want = opts.listOnly ? rel === ASSIGNMENT_FILE : wanted(rel);
      }
      if (!want) continue;
      if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) { out.problems.push(`${p}: a link or sub-repository, not a plain file`); continue; }
      const n = Number(size);
      if (!Number.isSafeInteger(n) || n > COURSE_LIMITS.fileBytes) { out.problems.push(`${p}: ${Math.ceil(n / 1024)} KB is more than the ${COURSE_LIMITS.fileBytes / 1024} KB one file may be`); continue; }
      total += n;
      if (total > COURSE_LIMITS.totalBytes) throw bad(413, `More than ${COURSE_LIMITS.totalBytes / 1024 / 1024} MB of files to read`);
      pick.push({ rel: p, oid, size: n });
    }
    if (pick.length) {
      const blobs = await readBlobs(scratch, pick.map((x) => x.oid), pick.map((x) => x.size));
      const dec = new TextDecoder('utf-8', { fatal: true });
      pick.forEach((x, i) => {
        try { out.files[x.rel] = dec.decode(blobs[i]); } catch { out.binary.push(x.rel); }
      });
    }
    return out;
  } finally {
    inFlight--;
    if (scratch) { try { fs.rmSync(scratch, { recursive: true, force: true }); } catch { /* left in the temp folder */ } }
  }
}
