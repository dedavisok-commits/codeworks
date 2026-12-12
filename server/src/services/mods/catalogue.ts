import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import type { CatalogueQuery, CataloguePage, CatalogueRow, CheckState, Pin, Reach, SortKey, SourcesState, SourceState } from './types.js';
import { isSafeBranch } from './store.js';

/**
 * The Find more list of the Mods window: the community catalogue
 * (mods.aidojo.si) and Anthropic's plugin directory (`claude plugin list --available --json`), each cached on disk,
 * normalised to one row per GitHub folder, merged, then sorted, filtered and paged for the window.
 *
 * Read only: it never installs, enables or adds anything in Claude Code.
 */

const COMMUNITY_URL = 'https://mods.aidojo.si/mods.json';
const COMMUNITY_TIMEOUT_MS = 60_000;
const ANTHROPIC_TIMEOUT_MS = 90_000;
const BODY_CAP = 64 * 1024 * 1024;
const COMMUNITY_MAX_AGE_MS = 6 * 3600_000;
const ANTHROPIC_MAX_AGE_MS = 3600_000;
/** After a failed read, wait this long before trying again by itself (a Refresh button press always tries). */
const RETRY_AFTER_FAIL_MS = 60_000;
const MARKETPLACES_TTL_MS = 10 * 60_000;
const DESCRIPTION_MAX = 400;
const OFFICIAL_MARKETPLACE = { name: 'claude-plugins-official', repo: 'anthropics/claude-plugins-official' };

const NO_VERSION = "Anthropic's list doesn't say which exact version this is";
const NOT_GITHUB = "It isn't on GitHub, so CodeWorks can't freeze an exact copy of it";

type Name = 'community' | 'anthropic';

/** Runs `claude <args>`; the cap and the timeout are the runner's job (the default one has both). */
export type CatalogueRunClaude = (args: string[], o?: { timeoutMs?: number }) => Promise<{ code: number; stdout: string; stderr?: string }>;
/** Per marketplace name: its GitHub repo and the commit at the head of its local clone. */
export type MarketplaceInfo = Record<string, { repo: string | null; head: string | null }>;

export interface CatalogueOptions {
  /** The cache folder (MODS_DIR/cache); made 0700 when missing. */
  dir: string;
  fetch?: typeof fetch;
  runClaude?: CatalogueRunClaude;
  now?: () => number;
  /** Replaces the default reader of ~/.claude/plugins/known_marketplaces.json (for tests). */
  marketplaces?: () => Promise<MarketplaceInfo>;
}

/* ---------------------------------------------------------------- small helpers */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const SHA40 = /^[0-9a-f]{40}$/i;
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const cut = (s: string): string => (s.length > DESCRIPTION_MAX ? `${s.slice(0, DESCRIPTION_MAX - 1)}…` : s);

/** 'owner/name' when it is a safe GitHub repo name (no '..'), else null. */
function cleanRepo(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const r = v.trim().replace(/\.git$/i, '').replace(/\/+$/, '');
  if (!REPO_RE.test(r)) return null;
  const [o, n] = r.split('/');
  if (o === '..' || n === '..' || o === '.' || n === '.') return null;
  return r;
}

/** The repo of an https://github.com/o/n(.git) address, else null (any other host, other schemes, extra path parts). */
function repoFromUrl(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = /^https:\/\/github\.com\/([^/?#]+)\/([^/?#]+?)(?:\.git)?\/*$/i.exec(v.trim());
  return m ? cleanRepo(`${m[1]}/${m[2]}`) : null;
}

/** A folder inside a repo as the pin wants it: no leading './', no trailing '/', '' is '.'; null for '..' or odd characters. */
export function normalisePath(p: unknown): string | null {
  if (typeof p !== 'string') return null;
  if (/[\u0000-\u001f\\]/.test(p)) return null;
  const parts = p.trim().split('/').filter((s) => s !== '' && s !== '.');
  if (parts.includes('..')) return null;
  return parts.length ? parts.join('/') : '.';
}

const rowIdFor = (repo: string, p: string): string => `gh:${repo.toLowerCase()}:${p}`;

/** Why a read failed, in words for the window. */
function reasonOf(e: unknown, seconds: number): string {
  const err = e as { name?: string; message?: string; timedOut?: boolean; tooBig?: boolean };
  if (err?.timedOut || err?.name === 'AbortError' || err?.name === 'TimeoutError') return `timed out after ${seconds} s`;
  if (err?.tooBig) return 'it is bigger than 64 MB';
  return (err?.message || String(e)).slice(0, 200);
}

/* ---------------------------------------------------------------- the community list */

const CHECKS = new Set(['passed', 'warnings', 'failed', 'unknown']);

interface CommunityParse {
  rows: CatalogueRow[];
  skipped: number;
  ignored: number;
  /** Per row id: the repo's default branch as the community list names it (only names safe to put in a GitHub address). */
  branches: Map<string, string>;
}

/**
 * Shape check, then one row per usable record. A bad record is skipped (counted) without failing the file; the file fails
 * only when its top shape is wrong or no record at all is usable. Only kinds 'mod' and 'builtin' are kept.
 */
export function parseCommunity(text: string): CommunityParse | null {
  let d: unknown;
  try { d = JSON.parse(text); } catch { return null; }
  if (!isObj(d) || !Array.isArray(d.mods)) return null;
  const byId = new Map<string, CatalogueRow>();
  const branchOf = new Map<CatalogueRow, string>();
  let skipped = 0; let ignored = 0; let usable = 0;
  for (const m of d.mods) {
    const repo = isObj(m) ? cleanRepo(m.repo) : null;
    const p = isObj(m) ? normalisePath(m.path) : null;
    if (!isObj(m) || !repo || p === null || typeof m.sourceCommit !== 'string' || !SHA40.test(m.sourceCommit) || typeof m.name !== 'string' || !m.name.trim()) { skipped++; continue; }
    usable++;
    if (m.kind !== 'mod' && m.kind !== 'builtin') { ignored++; continue; }
    const reachIn = isObj(m.reach) ? m.reach : null;
    const level = reachIn && (reachIn.level === 0 || reachIn.level === 1 || reachIn.level === 2 || reachIn.level === 3) ? reachIn.level : null;
    const reach: Reach | null = reachIn ? { level, name: typeof reachIn.name === 'string' ? reachIn.name : '', labels: strList(reachIn.labels) } : null;
    const status = isObj(m.validate) ? m.validate.status : null;
    const pushed = typeof m.pushedAt === 'string' && Number.isFinite(Date.parse(m.pushedAt)) ? m.pushedAt : null;
    // A link in the window must be a web address, nothing else.
    const home = strOrNull(m.homepage);
    const row: CatalogueRow = {
      id: rowIdFor(repo, p),
      name: m.name.trim(),
      description: cut(typeof m.description === 'string' ? m.description : ''),
      author: strOrNull(m.author),
      homepage: home && /^https?:\/\//i.test(home) ? home : null,
      pin: { repo, commit: m.sourceCommit.toLowerCase(), path: p },
      stars: typeof m.stars === 'number' && Number.isFinite(m.stars) ? m.stars : null,
      installs: null,
      updatedAt: pushed,
      reach,
      check: typeof status === 'string' && CHECKS.has(status) ? (status as CheckState) : 'unknown',
      draws: strList(m.draws),
      calls: strList(m.calls),
      community: true,
      anthropic: null,
      license: strOrNull(m.license),
      archived: m.archived === true,
      installable: true,
    };
    // The same folder under two spellings of the repo name: keep the better known one.
    if (typeof m.defaultBranch === 'string' && isSafeBranch(m.defaultBranch)) branchOf.set(row, m.defaultBranch);
    const had = byId.get(row.id);
    if (!had || (row.stars ?? -1) > (had.stars ?? -1)) byId.set(row.id, row);
  }
  if (usable === 0) return null;
  const branches = new Map<string, string>();
  for (const [id, row] of byId) { const b = branchOf.get(row); if (b !== undefined) branches.set(id, b); }
  return { rows: [...byId.values()], skipped, ignored, branches };
}

/* ---------------------------------------------------------------- Anthropic's list */

interface AnthropicItem { pluginId: string; name: string; description: string; marketplace: string; installs: number | null; source: unknown }

export function parseAnthropic(stdout: string): AnthropicItem[] | null {
  let d: unknown;
  try { d = JSON.parse(stdout); } catch {
    // Claude Code may print a notice before the JSON.
    const a = stdout.indexOf('{'); const b = stdout.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { d = JSON.parse(stdout.slice(a, b + 1)); } catch { return null; }
  }
  if (!isObj(d) || !Array.isArray(d.available)) return null;
  const out: AnthropicItem[] = [];
  for (const p of d.available) {
    if (!isObj(p) || typeof p.pluginId !== 'string' || !p.pluginId) continue;
    const at = p.pluginId.indexOf('@');
    const name = strOrNull(p.name) ?? (at > 0 ? p.pluginId.slice(0, at) : p.pluginId);
    const marketplace = strOrNull(p.marketplaceName) ?? (at > 0 ? p.pluginId.slice(at + 1) : '');
    out.push({
      pluginId: p.pluginId, name, marketplace, description: cut(typeof p.description === 'string' ? p.description : ''),
      installs: typeof p.installCount === 'number' && Number.isFinite(p.installCount) ? p.installCount : null, source: p.source,
    });
  }
  return out;
}

/** Anthropic's source -> an exact GitHub version, or the reason there isn't one. */
export function anthropicPin(source: unknown, marketplace: string, marketplaces: MarketplaceInfo): { pin: Pin } | { whyNot: string } {
  if (typeof source === 'string') {
    // './plugins/x': inside the marketplace's own repo, at the commit its clone is on.
    const p = normalisePath(source);
    const known = marketplaces[marketplace];
    const repo = known?.repo ?? (marketplace === OFFICIAL_MARKETPLACE.name ? OFFICIAL_MARKETPLACE.repo : null);
    if (p === null || !repo) return { whyNot: NO_VERSION };
    if (!known?.head || !SHA40.test(known.head)) return { whyNot: NO_VERSION };
    return { pin: { repo, commit: known.head.toLowerCase(), path: p } };
  }
  if (!isObj(source)) return { whyNot: NO_VERSION };
  const kind = source.source;
  if (kind !== 'url' && kind !== 'git-subdir' && kind !== 'github') return { whyNot: NO_VERSION };
  const repo = kind === 'github' ? cleanRepo(source.repo) : (repoFromUrl(source.url) ?? (typeof source.url === 'string' && REPO_RE.test(source.url) ? cleanRepo(source.url) : null));
  if (!repo) return { whyNot: NOT_GITHUB };
  if (typeof source.sha !== 'string' || !SHA40.test(source.sha)) return { whyNot: NO_VERSION };
  const p = kind === 'git-subdir' ? normalisePath(source.path) : '.';
  if (p === null) return { whyNot: NO_VERSION };
  return { pin: { repo, commit: source.sha.toLowerCase(), path: p } };
}

/* ---------------------------------------------------------------- default runners */

/** Spawns `claude` with an argument array (no shell); output capped at 64 MB; killed on timeout. */
export const defaultRunClaude: CatalogueRunClaude = (args, o) => new Promise((resolve, reject) => {
  const child = spawn('claude', args, { cwd: os.homedir(), stdio: ['ignore', 'pipe', 'pipe'] });
  const out: Buffer[] = []; let size = 0; let err = '';
  let settled = false;
  const finish = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); fn(); };
  const timer = setTimeout(() => {
    finish(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } reject(Object.assign(new Error('timed out'), { timedOut: true })); });
  }, o?.timeoutMs ?? ANTHROPIC_TIMEOUT_MS);
  timer.unref();
  child.stdout.on('data', (b: Buffer) => {
    size += b.length;
    if (size > BODY_CAP) { finish(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } reject(Object.assign(new Error('too big'), { tooBig: true })); }); return; }
    out.push(b);
  });
  child.stderr.on('data', (b: Buffer) => { if (err.length < 20_000) err += b.toString('utf8'); });
  child.on('error', (e) => finish(() => reject(e)));
  child.on('close', (code) => finish(() => resolve({ code: code ?? -1, stdout: Buffer.concat(out).toString('utf8'), stderr: err })));
});

function git(args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', args, { timeout: 10_000, maxBuffer: 1 << 20, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } }, (e, stdout) => resolve(e ? null : String(stdout).trim()));
  });
}

let mkCache: { at: number; value: Promise<MarketplaceInfo> } | null = null;
/**
 * ~/.claude/plugins/known_marketplaces.json (read only): per marketplace its GitHub repo and the commit its clone is on.
 * Cached for 10 minutes per process.
 */
export function defaultMarketplaces(): Promise<MarketplaceInfo> {
  if (mkCache && Date.now() - mkCache.at < MARKETPLACES_TTL_MS) return mkCache.value;
  const value = (async (): Promise<MarketplaceInfo> => {
    let known: unknown;
    try { known = JSON.parse(await fsp.readFile(path.join(os.homedir(), '.claude', 'plugins', 'known_marketplaces.json'), 'utf8')); } catch { return {}; }
    if (!isObj(known)) return {};
    const out: MarketplaceInfo = {};
    await Promise.all(Object.entries(known).map(async ([name, v]) => {
      if (!isObj(v)) return;
      const src = isObj(v.source) ? v.source : {};
      const repo = src.source === 'github' ? cleanRepo(src.repo) : repoFromUrl(src.url);
      const loc = typeof v.installLocation === 'string' && path.isAbsolute(v.installLocation) ? v.installLocation : null;
      const head = loc ? await git(['-C', loc, 'rev-parse', 'HEAD']) : null;
      out[name] = { repo, head: head && SHA40.test(head) ? head.toLowerCase() : null };
    }));
    return out;
  })();
  mkCache = { at: Date.now(), value };
  return value;
}

/* ---------------------------------------------------------------- the catalogue */

interface SourceData { fetchedAt: number | null; hasData: boolean; ok: boolean; count: number; stale: boolean; why?: string; lastFailAt: number | null }
interface Entry {
  row: CatalogueRow;
  /** Lower-cased name, description, author and repo, for the text filter. */
  hay: string;
  updated: number | null;
  reachLevel: number | null;
}

const CHECK_RANK: Record<CheckState, number> = { passed: 0, warnings: 1, unknown: 2, failed: 3 };
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

export class Catalogue {
  private readonly dir: string;
  private readonly fetchFn: typeof fetch;
  private readonly runClaude: CatalogueRunClaude;
  private readonly now: () => number;
  private readonly marketplaces: () => Promise<MarketplaceInfo>;

  private communityRows: CatalogueRow[] = [];
  /** The community list's default branch per row id (see defaultBranchOf). */
  private communityBranches = new Map<string, string>();
  private anthropicItems: AnthropicItem[] = [];
  private readonly state: Record<Name, SourceData> = {
    community: { fetchedAt: null, hasData: false, ok: false, count: 0, stale: false, lastFailAt: null },
    anthropic: { fetchedAt: null, hasData: false, ok: false, count: 0, stale: false, lastFailAt: null },
  };
  private readonly inflight: Partial<Record<Name, Promise<void>>> = {};
  private loading: Promise<void> | null = null;
  private dirty = true;
  private building: Promise<void> | null = null;
  private entries: Entry[] = [];
  private byId = new Map<string, CatalogueRow>();
  private sorted = new Map<string, Entry[]>();
  /** Records of the last community read that were left out for being malformed (not for their kind). */
  skippedCommunity = 0;

  constructor(o: CatalogueOptions) {
    this.dir = o.dir;
    this.fetchFn = o.fetch ?? fetch;
    this.runClaude = o.runClaude ?? defaultRunClaude;
    this.now = o.now ?? Date.now;
    this.marketplaces = o.marketplaces ?? defaultMarketplaces;
    if (!fs.existsSync(this.dir)) { fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 }); fs.chmodSync(this.dir, 0o700); }
  }

  /** Loads from the cache; a source older than its max age (community 6 h, Anthropic 1 h) refreshes in the background, force refreshes now. */
  async rows(force = false): Promise<{ rows: CatalogueRow[]; sources: SourcesState }> {
    await (this.loading ??= this.loadCache());
    const waits: Promise<void>[] = [];
    for (const name of ['community', 'anthropic'] as const) {
      const s = this.state[name];
      const now = this.now();
      const maxAge = name === 'community' ? COMMUNITY_MAX_AGE_MS : ANTHROPIC_MAX_AGE_MS;
      const due = force || s.fetchedAt === null || now - s.fetchedAt > maxAge;
      const backedOff = !force && s.lastFailAt !== null && now - s.lastFailAt < RETRY_AFTER_FAIL_MS;
      if (!due || backedOff) continue;
      const p = this.refresh(name);
      // Nothing cached to show yet, or the person asked: wait for it. Otherwise it runs behind this call.
      if (force || !s.hasData) waits.push(p);
    }
    if (waits.length) await Promise.all(waits);
    // A second caller arriving mid-rebuild (dirty is already false by then) still waits for it.
    if (this.dirty) this.building ??= this.rebuild().finally(() => { this.building = null; });
    if (this.building) await this.building;
    return { rows: this.entries.map((e) => e.row), sources: this.sources() };
  }

  /** Resolves when no refresh is running (for tests and for shutdown). */
  async whenIdle(): Promise<void> {
    while (this.inflight.community || this.inflight.anthropic) await Promise.all([this.inflight.community, this.inflight.anthropic]);
  }

  sources(): SourcesState {
    const one = (s: SourceData): SourceState => ({
      ok: s.ok, count: s.count, fetchedAt: s.fetchedAt, ...(s.stale ? { stale: true } : {}), ...(s.why ? { why: s.why } : {}),
    });
    return { community: one(this.state.community), anthropic: one(this.state.anthropic) };
  }

  async page(q: CatalogueQuery, installed: Map<string, string>): Promise<CataloguePage> {
    const { sources } = await this.rows();
    const sort: SortKey = q.sort ?? 'name';
    const dir = q.dir ?? (sort === 'name' ? 'asc' : 'desc');
    const text = (q.text ?? '').trim().toLowerCase();
    const reach = q.reach && q.reach.length ? new Set(q.reach) : null;
    const checks = q.check && q.check.length ? new Set<CheckState>(q.check) : null;
    const source = q.source ?? 'all';
    const kept = this.sortedEntries(sort, dir).filter((e) => {
      const r = e.row;
      if (text && !e.hay.includes(text)) return false;
      if (reach && !reach.has(r.reach?.level == null ? 'unknown' : String(r.reach.level))) return false;
      if (checks && !checks.has(r.check)) return false;
      if (source === 'community' && !r.community) return false;
      if (source === 'anthropic' && !r.anthropic) return false;
      if (q.installed && !installed.has(r.id)) return false;
      if (q.pane && !r.draws.includes('Pane')) return false;
      return true;
    });
    const offset = Number.isFinite(q.offset) ? Math.max(0, Math.floor(q.offset as number)) : 0;
    const limit = Number.isFinite(q.limit) ? Math.min(200, Math.max(1, Math.floor(q.limit as number))) : 100;
    const rows = kept.slice(offset, offset + limit).map((e) => ({ ...e.row, installedKey: installed.get(e.row.id) ?? null }));
    return { total: kept.length, offset, rows, sources };
  }

  async row(rowId: string): Promise<CatalogueRow | null> {
    await this.rows();
    return this.byId.get(rowId) ?? null;
  }

  /**
   * The repo's default branch as the community list names it, for a row whose pin is the community's commit (a row
   * Anthropic's list also has is pinned by Anthropic, so it gets null). Null too when the list names none, or one that
   * isn't a plain branch name. As of the last rows() call; the caller passes it to store.commitOnRepo.
   */
  defaultBranchOf(rowId: string): string | null {
    const row = this.byId.get(rowId);
    if (!row || !row.community || row.anthropic) return null;
    return this.communityBranches.get(rowId) ?? null;
  }

  /**
   * True when the row's pin is the one Anthropic's own directory (claude-plugins-official) gives, so the commit needs no
   * check that it is on the repo's own history. A row from another marketplace, or a community-only row, is false.
   * As of the last rows() call.
   */
  pinnedByAnthropic(rowId: string): boolean {
    const row = this.byId.get(rowId);
    return !!row && !!row.pin && row.anthropic?.marketplace === OFFICIAL_MARKETPLACE.name;
  }

  /* ------------------------------------------------------------ cache files */

  private file(name: Name, meta = false): string {
    return path.join(this.dir, meta ? `${name}.meta.json` : `${name}.json`);
  }

  /** Reads what an earlier run saved, once. A damaged or unreadable file counts as no copy. */
  private async loadCache(): Promise<void> {
    for (const name of ['community', 'anthropic'] as const) {
      try {
        const raw = await fsp.readFile(this.file(name), 'utf8');
        let fetchedAt: number | null = null;
        try {
          const m = JSON.parse(await fsp.readFile(this.file(name, true), 'utf8')) as { fetchedAt?: unknown };
          if (typeof m.fetchedAt === 'number' && Number.isFinite(m.fetchedAt)) fetchedAt = m.fetchedAt;
        } catch { /* no meta: use the file's time */ }
        if (fetchedAt === null) fetchedAt = (await fsp.stat(this.file(name))).mtimeMs;
        if (name === 'community') {
          const c = parseCommunity(raw);
          if (!c) continue;
          this.communityRows = c.rows; this.skippedCommunity = c.skipped; this.communityBranches = c.branches;
          this.setGood(name, fetchedAt, c.rows.length);
        } else {
          const a = parseAnthropic(raw);
          if (!a) continue;
          this.anthropicItems = a;
          this.setGood(name, fetchedAt, a.length);
        }
        this.dirty = true;
      } catch { /* no cache yet */ }
    }
  }

  private setGood(name: Name, fetchedAt: number, count: number): void {
    Object.assign(this.state[name], { fetchedAt, hasData: true, ok: true, count, stale: false, lastFailAt: null, why: undefined });
  }

  /** Saves the bytes exactly as received, through a temp file in the same folder so a crash never leaves half a file. */
  private async save(name: Name, bytes: Buffer, fetchedAt: number): Promise<void> {
    const tag = `${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    const write = async (final: string, data: string | Buffer) => {
      const tmp = path.join(this.dir, `.${path.basename(final)}.${tag}.tmp`);
      try {
        await fsp.writeFile(tmp, data, { mode: 0o600 });
        await fsp.rename(tmp, final);
      } catch (e) { await fsp.rm(tmp, { force: true }); throw e; }
    };
    await write(this.file(name), bytes);
    await write(this.file(name, true), JSON.stringify({ fetchedAt, bytes: bytes.length }));
  }

  /* ------------------------------------------------------------ refresh */

  /** At most one refresh of a source at a time; a second caller shares the first one's result. */
  private refresh(name: Name): Promise<void> {
    const had = this.inflight[name];
    if (had) return had;
    const p = (name === 'community' ? this.refreshCommunity() : this.refreshAnthropic()).finally(() => { delete this.inflight[name]; });
    this.inflight[name] = p;
    return p;
  }

  /** A failed read keeps the last good copy (shown as older) or, with none, marks the source as not readable. */
  private failed(name: Name, message: string): void {
    const s = this.state[name];
    s.lastFailAt = this.now();
    s.stale = s.hasData;
    s.ok = s.hasData;
    s.why = s.hasData ? `${message}; showing the older copy` : message;
  }

  private async refreshCommunity(): Promise<void> {
    const fail = (reason: string) => this.failed('community', `The community list at mods.aidojo.si couldn't be read (${reason})`);
    let bytes: Buffer;
    try { bytes = await this.download(); } catch (e) { fail(reasonOf(e, COMMUNITY_TIMEOUT_MS / 1000)); return; }
    const parsed = parseCommunity(bytes.toString('utf8'));
    if (!parsed) {
      this.failed('community', `The community list changed shape, so it can't be read${this.state.community.hasData ? '' : "; showing Anthropic's list only"}`);
      return;
    }
    const at = this.now();
    try { await this.save('community', bytes, at); } catch (e) { fail(`couldn't save it: ${reasonOf(e, 0)}`); return; }
    this.communityRows = parsed.rows; this.skippedCommunity = parsed.skipped; this.communityBranches = parsed.branches;
    this.setGood('community', at, parsed.rows.length);
    this.dirty = true;
  }

  /** GET the community list, counting bytes as they arrive so a huge reply stops at the cap. */
  private async download(): Promise<Buffer> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), COMMUNITY_TIMEOUT_MS);
    try {
      const res = await this.fetchFn(COMMUNITY_URL, { signal: ctl.signal, headers: { accept: 'application/json', 'user-agent': 'CodeWorks-Mods' } });
      if (!res.ok) throw new Error(`the server answered ${res.status}`);
      const tooBig = () => Object.assign(new Error('too big'), { tooBig: true });
      const declared = Number(res.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > BODY_CAP) throw tooBig();
      const chunks: Uint8Array[] = []; let size = 0;
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          if (ctl.signal.aborted) { void reader.cancel().catch(() => undefined); throw Object.assign(new Error('timed out'), { timedOut: true }); }
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > BODY_CAP) { void reader.cancel().catch(() => undefined); throw tooBig(); }
          chunks.push(value);
        }
      } else {
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.length > BODY_CAP) throw tooBig();
        chunks.push(buf);
      }
      return Buffer.concat(chunks);
    } finally { clearTimeout(timer); }
  }

  private async refreshAnthropic(): Promise<void> {
    const fail = (reason: string) => this.failed('anthropic', `Anthropic's list couldn't be read (${reason})`);
    let out: { code: number; stdout: string; stderr?: string };
    try { out = await this.runClaude(['plugin', 'list', '--available', '--json'], { timeoutMs: ANTHROPIC_TIMEOUT_MS }); } catch (e) { fail(reasonOf(e, ANTHROPIC_TIMEOUT_MS / 1000)); return; }
    if (out.code !== 0) { fail(`Claude Code exited with code ${out.code}`); return; }
    const items = parseAnthropic(out.stdout);
    if (!items) { this.failed('anthropic', `Anthropic's list changed shape, so it can't be read`); return; }
    const at = this.now();
    try { await this.save('anthropic', Buffer.from(out.stdout, 'utf8'), at); } catch (e) { fail(`couldn't save it: ${reasonOf(e, 0)}`); return; }
    this.anthropicItems = items;
    this.setGood('anthropic', at, items.length);
    this.dirty = true;
  }

  /* ------------------------------------------------------------ merge */

  /** One row per GitHub folder; rebuilt only after a source changed. */
  private async rebuild(): Promise<void> {
    this.dirty = false;
    let mk: MarketplaceInfo = {};
    // Only the './x' sources need the marketplace clones.
    if (this.anthropicItems.some((a) => typeof a.source === 'string')) { try { mk = await this.marketplaces(); } catch { mk = {}; } }

    // Anthropic: one entry per folder, Anthropic's own directory first, then the best known (most installs).
    const official = (i: AnthropicItem) => (i.marketplace === OFFICIAL_MARKETPLACE.name ? 1 : 0);
    const ant = new Map<string, { item: AnthropicItem; pin: Pin | null; whyNot?: string }>();
    for (const item of this.anthropicItems) {
      const r = anthropicPin(item.source, item.marketplace, mk);
      const key = 'pin' in r ? rowIdFor(r.pin.repo, r.pin.path) : `plugin:${item.pluginId}`;
      const had = ant.get(key);
      const better = !had || official(item) > official(had.item) || (official(item) === official(had.item) && (item.installs ?? -1) > (had.item.installs ?? -1));
      if (better) ant.set(key, { item, pin: 'pin' in r ? r.pin : null, whyNot: 'whyNot' in r ? r.whyNot : undefined });
    }

    const rows = new Map<string, CatalogueRow>();
    for (const c of this.communityRows) rows.set(c.id, c);
    for (const [id, { item, pin, whyNot }] of ant) {
      const anthropic = { pluginId: item.pluginId, marketplace: item.marketplace };
      const community = rows.get(id);
      if (community && pin) {
        // In both: the community's fields, Anthropic's name for it and installs, and ANTHROPIC'S pin. The community list
        // is a third party, and GitHub serves a commit pushed only to a fork under the original repo's name too, so a
        // community commit here could make someone else's code look like this listed plugin. (Only a row with an
        // Anthropic pin is keyed by its folder, so a merged row always has one; the check keeps it so.)
        rows.set(id, { ...community, anthropic, installs: item.installs, pin, installable: true });
        continue;
      }
      rows.set(id, {
        id, name: item.name, description: item.description, author: null, homepage: null, pin, stars: null, installs: item.installs,
        updatedAt: null, reach: null, check: 'unknown', draws: [], calls: [], community: false, anthropic, license: null, archived: false,
        installable: pin !== null, ...(pin ? {} : { whyNot: whyNot ?? NO_VERSION }),
      });
    }

    this.byId = rows;
    this.entries = [...rows.values()].map((row) => ({
      row,
      hay: `${row.name}\n${row.description}\n${row.author ?? ''}\n${row.pin?.repo ?? ''}`.toLowerCase(),
      updated: row.updatedAt ? Date.parse(row.updatedAt) : null,
      reachLevel: row.reach?.level ?? null,
    }));
    this.sorted.clear();
  }

  /** All entries in one order (kept until the next rebuild). Empty values go last whichever way it runs; ties by name. */
  private sortedEntries(sort: SortKey, dir: 'asc' | 'desc'): Entry[] {
    const key = `${sort}:${dir}`;
    const had = this.sorted.get(key);
    if (had) return had;
    const sign = dir === 'asc' ? 1 : -1;
    const value = (e: Entry): number | string | null => {
      switch (sort) {
        case 'name': return e.row.name;
        case 'stars': return e.row.stars;
        case 'installs': return e.row.installs;
        case 'updated': return e.updated !== null && Number.isFinite(e.updated) ? e.updated : null;
        case 'reach': return e.reachLevel;
        case 'check': return CHECK_RANK[e.row.check];
      }
    };
    const list = [...this.entries].sort((a, b) => {
      const va = value(a); const vb = value(b);
      if (va === null && vb !== null) return 1;
      if (vb === null && va !== null) return -1;
      if (va !== null && vb !== null) {
        const d = sort === 'name' ? collator.compare(va as string, vb as string) : (va as number) - (vb as number);
        if (d !== 0) return d * sign;
      }
      return collator.compare(a.row.name, b.row.name) || (a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0);
    });
    this.sorted.set(key, list);
    return list;
  }
}
