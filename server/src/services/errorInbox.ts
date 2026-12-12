import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { Ctx } from '../ctx.js';
import type { CwEvent } from '../lib/events.js';
import { projectOf } from '../lib/normalize.js';
import { maskSecrets } from './control/box.js';
import { SENSITIVE_SEGMENT } from '../routes/projects.js';
import { scanRootsOf } from './projects.js';
import { appUrl, buildFailed, commandDirs, commandFailure, commandKind, commandKinds, fingerprint, testsPassed, keepApache, maskUrl, parseApacheLine, parseMariadb, phpLocation, type ErrorRecord } from '../lib/errorParse.js';
import { readApache, isLocalHost, LocalSites } from './localSites.js';
import { sourceFor, type PathKind, type SourceDeps } from './pageCapture.js';
import { browsers, type BrowserError } from './browser.js';
import { blockedPort } from './browserProxy.js';
import { boxOfView } from './remote/sessionBox.js';
import { retention } from '../lib/retention.js';

/**
 * Error inbox: one list of errors from the owner's sites (Apache/PHP logs), MariaDB, the Browser window's
 * console, and test/build commands that failed in a CodeWorks session. The same error again only bumps a count; a
 * fixed one that happens again comes back as "came back". Everything is masked before it is stored.
 */

export type ErrorStatus = 'open' | 'fixed' | 'ignored';
export interface ErrorRow {
  id: number; fingerprint: string; source: string; project: string; level: string; message: string; file: string | null; line: number | null; url: string | null;
  count: number; first_seen: number; last_seen: number; status: ErrorStatus; status_at: number | null; came_back: number; samples: string;
}

/** A fix gets this long before a repeat counts as "came back" (requests already in flight, a page still open). */
export const GRACE_MS = 60_000;
const KEEP_SAMPLES = 5;
const MAX_ROWS = 2000;

/** Passwords in PHP code as they're usually written, which the general masker misses (code excerpts, log lines). */
const PHP_SECRETS: Array<[RegExp, string]> = [
  [/(\bdefine\s*\(\s*(["'])[^"']*(?:pass|pwd|secret|token|key|auth)[^"']*\2\s*,\s*)("[^"]*"|'[^']*')/gi, "$1'••••'"],
  [/((["'])[\w.-]*(?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|auth)[\w.-]*\2\s*=>\s*)("[^"]*"|'[^']*')/gi, "$1'••••'"],
  [/(\b(?:new\s+mysqli|mysqli_connect|new\s+PDO)\s*\(\s*(?:[^,()]+,\s*){2})("[^"]*"|'[^']*')/gi, "$1'••••'"], // third argument: the password
  [/(\bmysqli_real_connect\s*\(\s*(?:[^,()]+,\s*){3})("[^"]*"|'[^']*')/gi, "$1'••••'"],
];
/** Mask secrets, PHP password shapes and URL query values (tokens, personal data: names stay, values go). */
const mask = (s: string, n: number) => {
  let t = s.length > 4096 ? s.slice(0, 4096) : s;
  for (const [re, to] of PHP_SECRETS) t = t.replace(re, to);
  return maskSecrets(t).replace(/\bhttps?:\/\/[^\s"'<>]+|\[\/[^\]\s]*\]/g, (u) => maskUrl(u)).slice(0, n);
};
/** Control, invisible and direction characters (a path from a log can carry them). */
const UNSEEN_IN_PATH = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/g;
/** Config-like files: no code excerpt at all, whatever the masking would catch. */
const NO_EXCERPT = /^(\.env|config|settings|secrets?|credentials?|wp-config)\b/i;

export class ErrorInbox {
  private changedTimer: NodeJS.Timeout | null = null;
  private q;
  constructor(private ctx: Ctx) {
    const db = ctx.db;
    this.q = {
      byFp: db.prepare('SELECT * FROM errors WHERE fingerprint = ?'),
      insert: db.prepare(`INSERT INTO errors (fingerprint, source, project, level, message, file, line, url, first_seen, last_seen, samples) VALUES (?,?,?,?,?,?,?,?,?,?,?)`),
      count: db.prepare('SELECT COUNT(*) AS n FROM errors'),
      dropOld: db.prepare("DELETE FROM errors WHERE id = (SELECT id FROM errors ORDER BY status = 'open', last_seen LIMIT 1)"),
    };
  }

  /** Many occurrences in one transaction (a log read): one disk write, not one per line. */
  recordMany(rs: ErrorRecord[], now = Date.now()) {
    if (rs.length) this.ctx.db.transaction(() => { for (const r of rs) this.record(r, now); })();
  }

  private changed() {
    if (this.changedTimer) return;
    this.changedTimer = setTimeout(() => { this.changedTimer = null; this.ctx.bus.broadcast({ t: 'errors' }); }, 1500);
    this.changedTimer.unref();
  }

  /** Store one occurrence. Returns the row id, and whether a fixed error just came back. */
  record(r: ErrorRecord, now = Date.now()): { id: number; cameBack: boolean } {
    const message = mask(r.message.replace(/\s+/g, ' ').trim(), 1000) || '(no message)';
    const url = r.url ? maskUrl(mask(r.url, 500)) : null;
    const sample = mask(r.sample, 2000);
    // The path is shown on its own line (and in Fix with Claude): one line, no control or direction characters.
    const file = r.file ? r.file.replace(UNSEEN_IN_PATH, ' ').replace(/[^\S ]+/g, ' ').slice(0, 1000) || undefined : undefined;
    const fp = fingerprint({ ...r, message, url: url ?? undefined, file });
    const db = this.ctx.db;
    const old = this.q.byFp.get(fp) as ErrorRow | undefined;
    if (!old) {
      // Never more than MAX_ROWS: make room by dropping the oldest fixed/ignored entry (or, failing that, the oldest).
      if ((this.q.count.get() as { n: number }).n >= MAX_ROWS) this.q.dropOld.run();
      const info = this.q.insert.run(fp, r.source, r.project.slice(0, 80), r.level.slice(0, 16), message, file ?? null, r.line ?? null, url, now, now, JSON.stringify([{ at: now, text: sample }]));
      this.changed();
      return { id: Number(info.lastInsertRowid), cameBack: false };
    }
    const samples = [...(JSON.parse(old.samples) as Array<{ at: number; text: string }>), { at: now, text: sample }].slice(-KEEP_SAMPLES);
    const cameBack = old.status === 'fixed' && now - (old.status_at ?? 0) > GRACE_MS;
    db.prepare(`UPDATE errors SET count = count + 1, last_seen = ?, message = ?, url = COALESCE(?, url), samples = ?${cameBack ? ", status = 'open', status_at = ?, came_back = 1" : ''} WHERE id = ?`)
      .run(...[now, message, url, JSON.stringify(samples), ...(cameBack ? [now] : []), old.id]);
    if (cameBack) this.ctx.bus.broadcast({ t: 'errors', cameBack: { id: old.id, message, project: old.project } });
    else this.changed();
    return { id: old.id, cameBack };
  }

  list(f: { project?: string; source?: string; status?: string } = {}) {
    const where: string[] = [], args: unknown[] = [];
    if (f.project) { where.push('project = ?'); args.push(f.project); }
    if (f.source) { where.push('source = ?'); args.push(f.source); }
    if (f.status && f.status !== 'all') { where.push('status = ?'); args.push(f.status); }
    const rows = this.ctx.db.prepare(`SELECT id, source, project, level, message, file, line, url, count, first_seen, last_seen, status, status_at, came_back FROM errors
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY came_back DESC, last_seen DESC LIMIT 500`).all(...args);
    const projects = (this.ctx.db.prepare('SELECT DISTINCT project FROM errors ORDER BY project').all() as Array<{ project: string }>).map((x) => x.project);
    const counts = Object.fromEntries((this.ctx.db.prepare('SELECT status, COUNT(*) AS n FROM errors GROUP BY status').all() as Array<{ status: string; n: number }>).map((x) => [x.status, x.n]));
    return { items: rows, projects, counts };
  }

  summary() {
    const cameBack = this.ctx.db.prepare("SELECT id, message, project FROM errors WHERE came_back = 1 AND status = 'open' ORDER BY last_seen DESC LIMIT 20").all();
    const open = (this.ctx.db.prepare("SELECT COUNT(*) AS n FROM errors WHERE status = 'open'").get() as { n: number }).n;
    return { open, cameBack };
  }

  detail(id: number) {
    const row = this.ctx.db.prepare('SELECT * FROM errors WHERE id = ?').get(id) as ErrorRow | undefined;
    if (!row) return null;
    const { samples, fingerprint: _fp, ...rest } = row;
    void _fp;
    return { ...rest, samples: JSON.parse(samples) as Array<{ at: number; text: string }>, code: row.file && row.line ? this.codeAround(row.file, row.line) : null };
  }

  /** The lines around file:line, only for files inside the project folders (masked: config files hold passwords). */
  codeAround(file: string, line: number, span = 6): { file: string; start: number; lines: string[] } | null {
    try {
      const roots = this.ctx.settings.get().projectRoots.flatMap((r) => { try { return [fs.realpathSync(r)]; } catch { return []; } }); // a root that doesn't exist is skipped
      const real = fs.realpathSync(file);
      if (!roots.some((r) => real.startsWith(r + path.sep)) || SENSITIVE_SEGMENT.test(real) || NO_EXCERPT.test(path.basename(real))) return null;
      const st = fs.statSync(real);
      if (!st.isFile() || st.size > 2 * 1024 * 1024) return null;
      const all = fs.readFileSync(real, 'utf8').split('\n');
      const start = Math.max(1, line - span);
      return { file: real, start, lines: all.slice(start - 1, Math.min(all.length, line + span)).map((l) => mask(l, 400)) };
    } catch { return null; }
  }

  setStatus(id: number, status: ErrorStatus, now = Date.now()): boolean {
    const r = this.ctx.db.prepare('UPDATE errors SET status = ?, status_at = ?, came_back = 0 WHERE id = ?').run(status, now, id);
    if (r.changes) this.ctx.bus.broadcast({ t: 'errors' });
    return r.changes > 0;
  }

  /** Fixed and ignored entries go after 30 days (or the Data and retention period, lib/retention.ts); the list never holds more than 2000. */
  prune(now = Date.now()) {
    const db = this.ctx.db;
    db.prepare("DELETE FROM errors WHERE status != 'open' AND status_at < ?").run(now - retention().errorsDays * 86400_000);
    db.prepare(`DELETE FROM errors WHERE id NOT IN (SELECT id FROM errors ORDER BY last_seen DESC LIMIT ${MAX_ROWS})`).run();
  }

  /** Which project a file belongs to (basename of the project folder), or ''. */
  projectOfFile(file: string | undefined): string {
    if (!file) return '';
    const roots = scanRootsOf(this.ctx.settings.get());
    const inRoot = roots.some((r) => path.resolve(file).startsWith(path.resolve(r) + path.sep));
    return inRoot ? projectOf(file, roots) : '';
  }
}

/* ---------------- sources ---------------- */

interface Followed { file: string; ino: number; offset: number; carry: string; docRoot?: string }

/** Follows the error logs of the owner's Apache sites (not CodeWorks's own); starts at the end, survives logrotate. */
export class ApacheLogs {
  private logs = new Map<string, Followed>();
  private listedAt = 0;
  /** Where each log was read up to, kept across CodeWorks restarts so nothing logged meanwhile is missed. */
  constructor(private inbox: ErrorInbox, private vhosts = () => readApache(), private dir = '/var/log/apache2',
    private store: { get(): Record<string, { ino: number; offset: number }>; set(v: Record<string, { ino: number; offset: number }>): void } = { get: () => ({}), set: () => undefined }) {}
  private saved = '';
  private save() {
    const v = Object.fromEntries([...this.logs.values()].map((t) => [t.file, { ino: t.ino, offset: t.offset }]));
    const j = JSON.stringify(v);
    if (j !== this.saved) { this.saved = j; this.store.set(v); }
  }

  private list(now: number) {
    if (now - this.listedAt < 60_000 && this.logs.size) return;
    this.listedAt = now;
    const want = new Map<string, string | undefined>([[path.join(this.dir, 'error.log'), undefined]]);
    for (const v of this.vhosts()) {
      if (!v.errorLog || /codeworks/i.test(v.file) || /codeworks/i.test(v.errorLog)) continue;
      const f = path.isAbsolute(v.errorLog) ? v.errorLog : path.join('/var/log/apache2', v.errorLog);
      if (!want.has(f) || !want.get(f)) want.set(f, v.docRoot);
    }
    for (const f of this.logs.keys()) if (!want.has(f)) this.logs.delete(f);
    const before = this.store.get();
    for (const [f, docRoot] of want) {
      if (this.logs.has(f)) continue;
      try {
        const st = fs.statSync(f);
        const b = before[f];
        // Resume where the last run stopped. Rotated meanwhile: finish the old file (now <name>.1), then the new one
        // from its start. Seen for the first time: start at its end.
        let offset = st.size;
        if (b && b.ino === st.ino) offset = b.offset <= st.size ? b.offset : 0;
        else if (b) {
          try {
            const old = fs.statSync(`${f}.1`);
            if (old.ino === b.ino && b.offset <= old.size) { const tmp: Followed = { file: `${f}.1`, ino: b.ino, offset: b.offset, carry: '', docRoot }; while (tmp.offset < old.size) if (!this.read(tmp, tmp.file, old.size)) break; }
          } catch { /* gone */ }
          offset = 0;
        }
        this.logs.set(f, { file: f, ino: st.ino, offset, carry: '', docRoot });
      } catch { /* not there yet */ }
    }
  }

  tick(now = Date.now()) {
    this.list(now);
    for (const t of this.logs.values()) {
      let st: fs.Stats;
      try { st = fs.statSync(t.file); } catch { continue; }
      if (st.ino !== t.ino) {
        // Rotated: finish what was left in the old file (now <name>.1), then read the new one from its start.
        try { const old = fs.statSync(`${t.file}.1`); if (old.ino === t.ino) while (t.offset < old.size) if (!this.read(t, `${t.file}.1`, old.size)) break; } catch { /* gone */ }
        t.ino = st.ino; t.offset = 0; t.carry = '';
      } else if (st.size < t.offset) { t.offset = 0; t.carry = ''; }
      if (st.size > t.offset) this.read(t, t.file, st.size);
    }
    this.save();
  }

  /** Read at most 512 KB (a big backlog drains over a few ticks instead of stalling the server). False at the end. */
  private read(t: Followed, file: string, size: number): boolean {
    const len = Math.min(size - t.offset, 512 * 1024);
    if (len <= 0) return false;
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, buf, 0, len, t.offset); } finally { fs.closeSync(fd); }
    t.offset += len;
    const lines = (t.carry + buf.toString('utf8')).split('\n');
    t.carry = lines.pop() ?? '';
    this.inbox.recordMany(lines.map((l) => this.parse(l, t.docRoot)).filter((r): r is ErrorRecord => !!r));
    return true;
  }

  line(l: string, docRoot?: string) { const r = this.parse(l, docRoot); if (r) this.inbox.record(r); }

  private parse(l: string, docRoot?: string): ErrorRecord | null {
    const a = parseApacheLine(l);
    if (!a) return null;
    const source = keepApache(a);
    if (!source) return null;
    const loc = phpLocation(a.message);
    // Project: the PHP file, else a path the message names, else the site's folder if it is a project (not ~/projects).
    const named = /(?:^|\s)(\/[^\s:,]+)/.exec(a.message)?.[1];
    const project = this.inbox.projectOfFile(loc.file) || this.inbox.projectOfFile(named) || this.inbox.projectOfFile(docRoot) || 'apache';
    return { source, project, level: a.level, message: a.message, ...loc, url: appUrl(a.message) ?? a.referer, sample: l };
  }
}

/** MariaDB writes its log to the systemd journal: read new entries with journalctl (readable through group adm). */
export class MariadbJournal {
  private busy = false;
  constructor(private inbox: ErrorInbox, private run: (args: string[]) => Promise<string> = journalctl,
    private store: { get(): string | null; set(c: string): void } = memoryCursor()) {}
  private reset = false;
  private get cursor(): string | null { if (this.reset) { this.reset = false; return null; } return this.store.get(); }
  private set cursor(c: string | null) { if (c) this.store.set(c); }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      if (!this.cursor) { // start from now
        const out = await this.run(['-u', 'mariadb', '-n', '0', '--show-cursor', '--no-pager']);
        this.cursor = /-- cursor: (\S+)/.exec(out)?.[1] ?? null;
        return;
      }
      // The oldest 1000 entries after the cursor (about 1 MB); a backlog drains over a few ticks.
      const out = await this.run(['-u', 'mariadb', '-o', 'json', '--no-pager', '--show-cursor', '-n', '1000', `--after-cursor=${this.cursor}`]);
      for (const line of out.split('\n')) {
        const c = /^-- cursor: (\S+)/.exec(line);
        if (c) { this.cursor = c[1]; continue; }
        let j: { MESSAGE?: unknown };
        try { j = JSON.parse(line); } catch { continue; }
        const msg = typeof j.MESSAGE === 'string' ? j.MESSAGE : '';
        const p = parseMariadb(msg);
        if (p) this.inbox.record({ source: 'mysql', project: 'mariadb', level: p.level, message: p.message, sample: msg });
      }
    } catch (e) {
      // Too much at once or a cursor journald no longer knows: start again from now rather than stay stuck.
      if ((e as NodeJS.ErrnoException).code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || /cursor/i.test(String((e as Error).message))) this.reset = true;
    } finally { this.busy = false; }
  }
}

function memoryCursor() { let c: string | null = null; return { get: () => c, set: (v: string) => { c = v; } }; }

function journalctl(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    // Exact program, arguments built here only (no shell); a cursor is the only variable part.
    execFile('journalctl', args, { timeout: 15_000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

/** Test and build commands that failed in a CodeWorks session's main thread (hook PostToolUseFailure). */
export function onToolFailure(ctx: Ctx, inbox: ErrorInbox, e: CwEvent) {
  if (e.kind !== 'tool_failure' || e.agent !== 'main') return;
  const p = e.payload as { tool_name?: string; tool_input?: { command?: unknown }; error?: unknown; is_interrupt?: unknown; cwd?: unknown };
  if (p.tool_name !== 'Bash' || p.is_interrupt === true) return;
  const v = ctx.sessions.get(e.session_id);
  if (!v?.tmux) return; // only sessions CodeWorks runs (not workflow subagents or other Claude processes)
  // A session on another box: the paths in its error are on the box, and looking them up here (and later showing the code
  // around one) would show a this server file of the same path. The Error inbox per box is the second pass (2d).
  if (boxOfView(v)) return;
  const cmd = typeof p.tool_input?.command === 'string' ? p.tool_input.command : '';
  let kind = commandKind(cmd);
  const out = typeof p.error === 'string' ? p.error : '';
  if (!kind || !/^Exit code \d+/.test(out)) return; // denied or blocked calls aren't failures of the code
  // The tests in the chain passed (their summary says so): the exit code came from another step, like a git command.
  // Only a build's own failure counts then; anything else is not a failed test or build.
  if (kind === 'test' && testsPassed(out)) kind = commandKinds(cmd).has('build') && buildFailed(out) ? 'build' : null;
  if (!kind) return;
  const cwd = typeof p.cwd === 'string' && p.cwd ? p.cwd : v.cwd;
  const f = commandFailure(out, cwd, commandDirs(cmd, cwd), (p) => fs.existsSync(p));
  if (f.message === 'Command failed') return; // nothing but "Exit code N": no error to show
  inbox.record({ source: kind, project: e.project || v.project, level: 'error', message: f.message, file: f.file, line: f.line,
    sample: `$ ${cmd.slice(0, 500)}\n${out.slice(0, 3000)}` });
}

/** A page on one of CodeWorks's own ports, which the Browser window blocks by design; its 403 isn't a site error. */
export function isCodeworksPage(u: URL): boolean {
  return blockedPort(Number(u.port || (u.protocol === 'https:' ? 443 : 80)));
}

/** Console errors and uncaught exceptions of pages open in the Browser window, for this server's own sites only. */
export async function onBrowserError(ctx: Ctx, inbox: ErrorInbox, e: BrowserError, deps: () => Promise<SourceDeps>) {
  if (e.reach !== 'ours') return;
  let page: URL;
  try { page = new URL(e.pageUrl); } catch { return; }
  if (!/^https?:$/.test(page.protocol) || !(await isLocalHost(page.hostname))) return; // not production, not the world
  if (isCodeworksPage(page)) return; // CodeWorks's own ports: the Browser window refuses them on purpose (403)
  const d = await deps();
  const src = await sourceFor(e.pageUrl, d).catch(() => null);
  let file: string | undefined, line: number | undefined;
  if (e.location?.url && /^https?:/.test(e.location.url)) {
    const s = await sourceFor(e.location.url, d).catch(() => null);
    if (s?.file) { file = s.file; line = typeof e.location.lineNumber === 'number' ? e.location.lineNumber + 1 : undefined; }
  }
  inbox.record({ source: 'browser', project: src?.projectName ?? (inbox.projectOfFile(src?.file ?? undefined) || 'browser'), level: 'error', message: e.text, file, line,
    url: e.pageUrl, sample: [e.text, e.stack ?? ''].filter(Boolean).join('\n') });
}

const inboxes = new WeakMap<object, ErrorInbox>();
export function errorInbox(ctx: Ctx): ErrorInbox {
  let i = inboxes.get(ctx);
  if (!i) { i = new ErrorInbox(ctx); inboxes.set(ctx, i); }
  return i;
}

const pathKind = (p: string): PathKind => {
  try { const st = fs.statSync(p); return st.isFile() ? 'file' : st.isDirectory() ? 'dir' : null; } catch { return null; }
};

/**
 * Start every source (called once from startServices). The first prune is not here: startServices runs it once the
 * features' services are up, so it reads the Data and retention period and not the 30-day default.
 */
export function startErrorInbox(ctx: Ctx) {
  const inbox = errorInbox(ctx);
  const apache = new ApacheLogs(inbox, () => readApache(), '/var/log/apache2', {
    get: () => ctx.kv.get<Record<string, { ino: number; offset: number }>>('errorLogOffsets', {}), set: (v) => ctx.kv.set('errorLogOffsets', v),
  });
  let cursor: string | null = ctx.kv.get<string | null>('mariadbCursor', null);
  const mariadb = new MariadbJournal(inbox, undefined, { get: () => cursor, set: (c) => { if (c !== cursor) { cursor = c; ctx.kv.set('mariadbCursor', c); } } });
  const tickApache = () => { try { apache.tick(); } catch { /* keep going */ } };
  setTimeout(tickApache, 2000).unref(); // after the server is listening
  const a = setInterval(tickApache, 5000); a.unref();
  const m = setInterval(() => void mariadb.tick(), 30_000); m.unref();
  void mariadb.tick();
  const p = setInterval(() => inbox.prune(), 6 * 3600_000); p.unref();
  ctx.bus.on('event', (e: CwEvent) => { try { onToolFailure(ctx, inbox, e); } catch { /* never disturb ingest */ } });
  const projects = () => (ctx.snapshot.projects ?? []) as Array<{ path: string; name: string }>;
  const sites = new LocalSites({ labels: () => ctx.kv.get<Record<string, string>>('portLabels', {}), projects });
  // The site and port lookups (Apache config, `ss`) are cached for 10 s: a page logging errors in a loop costs one.
  let vh: { at: number; v: ReturnType<typeof readApache> } | null = null;
  let ports: { at: number; p: ReturnType<LocalSites['ports']> } | null = null;
  const deps = async (): Promise<SourceDeps> => {
    if (!vh || Date.now() - vh.at > 10_000) vh = { at: Date.now(), v: readApache() };
    return {
      vhosts: vh.v, projects: projects(), isLocal: isLocalHost, ourServer: async () => undefined, kind: pathKind,
      devServer: async (port) => {
        if (!ports || Date.now() - ports.at > 10_000) ports = { at: Date.now(), p: sites.ports() };
        const x = (await ports.p).find((y) => y.port === port && y.kind === 'dev');
        return x ? { label: x.label, cwd: x.cwd, detail: x.detail } : null;
      },
    };
  };
  // The same error from the same page within 5 s is one occurrence (render loops, polling).
  const recent = new Map<string, number>();
  browsers.setErrorSink((e) => {
    const key = `${e.pageUrl}|${e.location?.url ?? ''}|${e.text}`;
    const now = Date.now();
    if (now - (recent.get(key) ?? 0) < 5000) return;
    recent.set(key, now);
    if (recent.size > 500) for (const [k, t] of recent) if (now - t > 5000) recent.delete(k);
    void onBrowserError(ctx, inbox, e, deps).catch(() => undefined);
  });
}
