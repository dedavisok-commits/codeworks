import { api } from '../../lib/api';

/**
 * The Mods window's types and calls. The types mirror server/src/services/mods/types.ts (the
 * web app never imports server code); the small pure helpers at the bottom decide the words and colours the window shows.
 */

/** One exact version of a mod's files: a folder of a GitHub repo at a commit. */
export interface Pin { repo: string; commit: string; path: string }

/** The community catalogue's reach grade: 0 draws only, 1 reads, 2 writes or runs, 3 network; null unknown. */
export interface Reach { level: 0 | 1 | 2 | 3 | null; name: string; labels: string[] }
export type CheckState = 'passed' | 'warnings' | 'failed' | 'unknown';

export interface CatalogueRow {
  id: string;
  name: string;
  description: string;
  author: string | null;
  homepage: string | null;
  pin: Pin | null;
  stars: number | null;
  installs: number | null;
  updatedAt: string | null;
  reach: Reach | null;
  check: CheckState;
  draws: string[];
  calls: string[];
  community: boolean;
  anthropic: { pluginId: string; marketplace: string } | null;
  license: string | null;
  archived: boolean;
  installable: boolean;
  whyNot?: string;
}
export type ListedRow = CatalogueRow & { installedKey: string | null };

export interface SourceState { ok: boolean; count: number; fetchedAt: number | null; stale?: boolean; why?: string }
export interface SourcesState { community: SourceState; anthropic: SourceState }

export type SortKey = 'name' | 'stars' | 'installs' | 'updated' | 'reach' | 'check';
export interface CatalogueQuery {
  text?: string;
  sort?: SortKey;
  dir?: 'asc' | 'desc';
  reach?: string[];
  check?: CheckState[];
  source?: 'all' | 'community' | 'anthropic';
  installed?: boolean;
  pane?: boolean;
  offset?: number;
  limit?: number;
}
export interface CataloguePage { total: number; offset: number; rows: ListedRow[]; sources: SourcesState }

export interface ScanHit { file: string; line: number; text: string }
export interface StaticScan {
  files: Array<{ path: string; bytes: number; text: boolean }>;
  textBytes: number;
  hits: { files: ScanHit[]; programs: ScanHit[]; network: ScanHit[]; environment: ScanHit[]; secrets: ScanHit[]; offLimits: ScanHit[]; obscure: ScanHit[]; downloads?: ScanHit[] };
  /** How many hits of each kind in all (hits keeps only some); missing in checks made before 2026-10-30's change. */
  counts?: Partial<Record<keyof StaticScan['hits'], number>>;
}
export interface ValidateReport { ok: boolean; errors: string[]; warnings: string[]; notes: string[] }

/** What a mod adds to every session, and what its calls mean in plain words (server: services/mods/plainCalls.ts). */
export interface PlainCallLine { kind: 'reach' | 'spends' | 'quiet' | 'unknown'; text: string }
export interface PlainCalls { found: boolean; lines: PlainCallLine[] }
export interface PluginCost {
  parsed: boolean;
  alwaysOn: number | null;
  qualifier: '~' | '<';
  inventory: { skills: number; agents: number; hooks: number; mcp: number; lsp: number } | null;
  components: Array<{ name: string; alwaysOn: string; onInvoke: string }>;
  claudeVersion: string | null;
  line: string;
  chip: string;
  why?: string;
}

export interface ReachVerdict { uses: boolean; what: string; why: string }
export interface Verdict {
  summary: string;
  recommendation: 'ok' | 'caution' | 'dont';
  reaches: { files: ReachVerdict; programs: ReachVerdict; network: ReachVerdict; environment: ReachVerdict };
  dataGoesTo: string;
  secrets: { touches: boolean; what: string };
  offLimits: { touches: boolean; what: string };
  changesClaude: string;
  concerns: string[];
  filesRead: number;
  needsColumns: number | null;
  disagreements?: string[];
}
export interface TurnOn { allowed: boolean; why?: string; warning?: string }

export type JobStage = 'queued' | 'downloading' | 'checking' | 'reviewing' | 'ready' | 'failed' | 'cancelled';
export interface Job {
  id: string;
  kind: 'install' | 'update';
  rowId: string;
  name: string;
  project: string;
  pin: Pin;
  stage: JobStage;
  startedAt: number;
  stageAt: number;
  error?: string;
  key?: string;
  fromKey?: string;
  verdict?: Verdict;
  turnOn?: TurnOn;
  changed?: { added: string[]; removed: string[]; changed: string[] };
  /** What it draws ('Pane' for a side pane), from the list. */
  draws?: string[];
  cost?: PluginCost;
  calls?: PlainCalls;
}

export interface ModRecord {
  key: string;
  rowId: string;
  name: string;
  description: string;
  pin: Pin;
  rootRel: string;
  source: 'community' | 'anthropic' | 'both' | 'shelf';
  pluginId?: string;
  status: 'pending' | 'approved';
  frozenAt: number;
  approvedAt?: number;
  fingerprint: string;
  files: number;
  bytes: number;
  draws: string[];
  needsColumns: number | null;
  verdict: Verdict;
  turnOn: TurnOn;
  replacedBy?: string;
  cost?: PluginCost;
  calls?: PlainCalls;
}

export type HistoryWhat = 'installed' | 'on' | 'off' | 'emergency-off' | 'refused' | 'updated' | 'declined' | 'restarted';
export interface HistoryEntry { at: number; what: HistoryWhat; key: string; name: string; detail?: string }

export interface ModSummary {
  key: string;
  rowId: string;
  name: string;
  description: string;
  pin: Pin;
  status: 'pending' | 'approved';
  frozenAt: number;
  approvedAt?: number;
  recommendation: Verdict['recommendation'];
  summary: string;
  turnOn: TurnOn;
  draws: string[];
  needsColumns: number | null;
  onIn: string[];
  replacedBy?: string;
  cost?: PluginCost;
  /** Memory free right now, for a mod that brings a language server (while the memory headroom check is on). */
  headroomNote?: string;
}
export interface MineState { mods: ModSummary[]; jobs: Job[] }

export interface SessionMods { tmux: string; sessionId: string; name: string; loaded: string[] }
export interface ProjectMod extends ModSummary { loadedIn: SessionMods[]; notLoadedIn: SessionMods[]; refused?: string }
export interface ProjectState {
  project: string;
  on: ProjectMod[];
  available: ModSummary[];
  sessions: SessionMods[];
  history: HistoryEntry[];
  jobs: Job[];
  restarted?: string[];
  /** Mods running sessions still have loaded that aren't on here (turned off, or an older version). */
  lingering?: Array<ModSummary & { loadedIn: SessionMods[] }>;
}
export interface CheckDetail { record: ModRecord; scan: StaticScan; validate: ValidateReport; raw: string }

/* ---------------- calls ---------------- */

const enc = encodeURIComponent;

/** The catalogue's address for a query: arrays as repeated parameters (reach=1&reach=2), true flags as 1, nothing for a default. */
export function catalogueUrl(q: CatalogueQuery): string {
  const p = new URLSearchParams();
  if (q.text) p.set('text', q.text);
  if (q.sort) p.set('sort', q.sort);
  if (q.dir) p.set('dir', q.dir);
  for (const r of q.reach ?? []) p.append('reach', r);
  for (const c of q.check ?? []) p.append('check', c);
  if (q.source && q.source !== 'all') p.set('source', q.source);
  if (q.installed) p.set('installed', '1');
  if (q.pane) p.set('pane', '1');
  if (q.offset) p.set('offset', String(q.offset));
  if (q.limit) p.set('limit', String(q.limit));
  const s = p.toString();
  return `/api/mods/catalogue${s ? `?${s}` : ''}`;
}

export const modsCatalogue = (q: CatalogueQuery) => api<CataloguePage>(catalogueUrl(q));
export const modsRefresh = () => api<SourcesState>('/api/mods/catalogue/refresh', { method: 'POST', body: {} });
/** The Recommended tab's list (server: services/mods/shelf.ts). */
export interface ShelfItem {
  id: string; rowId: string; stack: string; name: string; why: string; pin: Pin; checkedOn: string;
  kind: 'general' | 'method' | 'role'; license: string; licenseChecked: string; note: string;
  installedKey: string | null; installing: boolean;
}
export interface ShelfState { checkedOn: string; entries: ShelfItem[] }
export const modsShelf = () => api<ShelfState>('/api/mods/shelf');
/** Language help for a project (server: services/mods/langPack.ts). Reports only: nothing is installed or run. */
export interface LanguageHelp {
  id: string; label: string; files: number; program: string; foundAt: string | null; pinned: 'absent' | 'matches' | 'differs' | 'none';
  command: string | null; plugin: string | null; otherWay: string; blocked: string | null; memory: 'not measured';
}
export interface LanguageState { project: string; truncated: boolean; languages: LanguageHelp[]; toolsDir: string }
export const modsLanguages = (project: string, fresh = false) => api<LanguageState>(`/api/mods/languages?project=${enc(project)}${fresh ? '&fresh=1' : ''}`);
/** Behaviour tests (server: lib/evalRunner.ts, services/mods/index.ts). Counts of runs, never dollars. */
export interface EvalPlan { cases: number; runs: number; agentRunsWith: number; agentRunsWithout: number; agentRuns: number; judgeCalls: 0 }
export type EvalCheckKind = 'text' | 'no-text' | 'tool' | 'no-tool';
export interface EvalFormCase { id: string; prompt: string; kind: EvalCheckKind; value: string }
export interface EvalCaseResult { name: string; score: number | null; delta: number | null }
export interface EvalSummary { partial: boolean; partialReason: string | null; claudeVersion: string | null; costUsd: number | null; durationSeconds: number | null; overallScore: number | null; meanDelta: number | null; casesPassed: number | null; casesTotal: number | null; cases: EvalCaseResult[] }
export type EvalOutcome = { ok: true; plan: EvalPlan; summary: EvalSummary } | { ok: false; why: string };
export interface EvalStatus { running: { startedAt: number; plan: EvalPlan } | null; last: { at: number; plan: EvalPlan; outcome: EvalOutcome } | null }
/** The form's cases as the server takes them: one check each. */
export function evalCasesBody(cases: EvalFormCase[]) {
  return cases.map((c) => ({
    id: c.id.trim(), prompt: c.prompt,
    graders: [c.kind === 'tool' || c.kind === 'no-tool' ? { type: 'tool_used', tool: c.value.trim(), mustBeUsed: c.kind === 'tool' } : { type: 'regex', pattern: c.value, mustContain: c.kind === 'text' }],
  }));
}
export const modsEvalStatus = (key: string) => api<EvalStatus>(`/api/mods/eval?key=${enc(key)}`);
export const modsEvalPlan = (key: string, cases: EvalFormCase[], runs: number) => api<{ plan: EvalPlan }>('/api/mods/eval/plan', { body: { key, cases: evalCasesBody(cases), runs } });
export const modsEvalRun = (key: string, cases: EvalFormCase[], runs: number, confirmRuns: number) => api<{ running: true; plan: EvalPlan }>('/api/mods/eval/run', { body: { key, cases: evalCasesBody(cases), runs, confirmRuns } });
export const modsEvalCancel = (key: string) => api<{ running: null }>('/api/mods/eval/cancel', { body: { key } });
export const modsMine = () => api<MineState>('/api/mods/mine');
export const modsProject = (project: string) => api<ProjectState>(`/api/mods/project?project=${enc(project)}`);
export const modsCheck = (key: string) => api<CheckDetail>(`/api/mods/check?key=${enc(key)}`);
export const modsInstall = (rowId: string, project: string) => api<Job>('/api/mods/install', { body: { rowId, project } });
export const modsCancel = (id: string) => api<Job>('/api/mods/jobs/cancel', { body: { id } });
export const modsApprove = (jobId: string, project: string) => api<ProjectState>('/api/mods/approve', { body: { jobId, project } });
export const modsDecline = (jobId: string) => api<MineState>('/api/mods/decline', { body: { jobId } });
export const modsOn = (project: string, key: string) => api<ProjectState>('/api/mods/on', { body: { project, key } });
export const modsOff = (project: string, key: string, emergency = false) =>
  api<ProjectState>('/api/mods/off', { body: { project, key, ...(emergency ? { emergency: true } : {}) } });
export const modsRestart = (tmux: string) => api<{ tmux: string; sessionId: string }>('/api/mods/restart', { body: { tmux } });
/** `project` is the project whose card shows the update's job (the contract's body is {key}; the extra field says where the card goes). */
export const modsUpdates = (key: string, project: string) => api<{ upToDate: true; shelf?: true } | Job>('/api/mods/updates', { body: { key, project } });
export const modsRemove = (key: string) => api<MineState>('/api/mods/remove', { body: { key } });

/* ---------------- words, colours, small helpers ---------------- */

/** The jobs that are still working: the window asks about them every 2 seconds. */
export const RUNNING: ReadonlySet<JobStage> = new Set<JobStage>(['queued', 'downloading', 'checking', 'reviewing']);
export const isRunning = (stage: JobStage) => RUNNING.has(stage);
export const POLL_FAST_MS = 2000;
export const POLL_SLOW_MS = 10000;
/** How long to wait before asking the project again: quick while any job works, slow otherwise. */
export const pollMs = (jobs: Job[] | undefined) => ((jobs ?? []).some((j) => isRunning(j.stage)) ? POLL_FAST_MS : POLL_SLOW_MS);

export const STAGE_WORDS: Record<JobStage, string> = {
  queued: 'Waiting for another check to finish',
  downloading: 'Downloading the frozen copy (one exact version)',
  checking: "Claude Code's own check of the files",
  reviewing: 'Opus is reading every file (this can take several minutes)',
  ready: 'The check is done',
  failed: "The check didn't finish",
  cancelled: 'Cancelled',
};
export const stageWord = (stage: JobStage) => STAGE_WORDS[stage];

type BadgeColor = 'success' | 'informative' | 'warning' | 'danger' | 'subtle' | 'important' | 'brand';

/** How much a mod can reach, as the catalogue grades it. */
export function reachBadge(reach: Reach | null): { label: string; color: BadgeColor } {
  switch (reach?.level) {
    case 0: return { label: 'Draws only', color: 'success' };
    case 1: return { label: 'Reads', color: 'informative' };
    case 2: return { label: 'Writes or runs', color: 'warning' };
    case 3: return { label: 'Network', color: 'danger' };
    default: return { label: 'Not graded', color: 'subtle' };
  }
}
export const REACH_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '0', label: 'Draws only' }, { value: '1', label: 'Reads' }, { value: '2', label: 'Writes or runs' }, { value: '3', label: 'Network' }, { value: 'unknown', label: 'Not graded' },
];
export const CHECK_BADGE: Record<CheckState, { label: string; color: BadgeColor }> = {
  passed: { label: 'Passed', color: 'success' },
  warnings: { label: 'Warnings', color: 'warning' },
  failed: { label: 'Failed', color: 'danger' },
  unknown: { label: 'Not checked', color: 'subtle' },
};
export const CHECK_OPTIONS: Array<{ value: CheckState; label: string }> = [
  { value: 'passed', label: 'Passed' }, { value: 'warnings', label: 'Warnings' }, { value: 'failed', label: 'Failed' }, { value: 'unknown', label: 'Not checked' },
];
/** The mod's source, as the badges the Source column shows (both when it is in both lists). */
export function sourceBadges(r: Pick<CatalogueRow, 'community' | 'anthropic'>): string[] {
  return [...(r.community ? ['Community'] : []), ...(r.anthropic ? ['Anthropic'] : [])];
}

/** Clicking a header: the same one flips its direction; a new one starts with names A to Z and everything else biggest first. */
export function nextSort(cur: { sort: SortKey; dir: 'asc' | 'desc' }, key: SortKey): { sort: SortKey; dir: 'asc' | 'desc' } {
  if (cur.sort === key) return { sort: key, dir: cur.dir === 'asc' ? 'desc' : 'asc' };
  return { sort: key, dir: key === 'name' ? 'asc' : 'desc' };
}

/** The first 7 characters of a commit. */
export const shortCommit = (commit: string) => commit.slice(0, 7);
/** Where the frozen version came from, as a GitHub address. */
export const githubUrl = (pin: Pin) => `https://github.com/${pin.repo}/tree/${pin.commit}${pin.path && pin.path !== '.' ? `/${pin.path}` : ''}`;
/** "owner/name @ 1a2b3c4" (and the folder when it isn't the root). */
export const versionText = (pin: Pin) => `${pin.repo}${pin.path && pin.path !== '.' ? `/${pin.path}` : ''} @ ${shortCommit(pin.commit)}`;
/** The last part of a folder path. */
export const folderName = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path;

/** "3 days ago", from an ISO time or a millisecond time; '' when there is none. */
export function relTime(t: string | number | null | undefined, now = Date.now()): string {
  if (t === null || t === undefined || t === '') return '';
  const ms = typeof t === 'number' ? t : Date.parse(t);
  if (!Number.isFinite(ms)) return '';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'just now';
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'} ago`;
  if (s < 3600) return unit(Math.floor(s / 60), 'minute');
  if (s < 86400) return unit(Math.floor(s / 3600), 'hour');
  if (s < 86400 * 30) return unit(Math.floor(s / 86400), 'day');
  if (s < 86400 * 365) return unit(Math.floor(s / (86400 * 30)), 'month');
  return unit(Math.floor(s / (86400 * 365)), 'year');
}

/** The side-pane note ("Draws a side pane in the Terminal window (needs at least 120 columns)") or '' when the mod draws none. */
export function paneNote(draws: string[] | undefined, needsColumns: number | null | undefined): string {
  const pane = (draws ?? []).includes('Pane') || (needsColumns !== null && needsColumns !== undefined);
  if (!pane) return '';
  return `Draws a side pane in the Terminal window${needsColumns ? ` (needs at least ${needsColumns} columns)` : ''}`;
}

export const HISTORY_WORDS: Record<HistoryWhat, string> = {
  installed: 'Added to My mods',
  on: 'Turned on for this project',
  off: 'Turned off',
  'emergency-off': 'Emergency off',
  refused: 'Not loaded',
  updated: 'Switched to a newer version',
  declined: 'Not added',
  restarted: 'Session restarted',
};

/** The four ways a mod can reach out, in the order the verdict lists them. */
export const REACH_ROWS: Array<{ key: keyof Verdict['reaches']; label: string }> = [
  { key: 'files', label: 'Files' }, { key: 'programs', label: 'Programs' }, { key: 'network', label: 'Network' }, { key: 'environment', label: 'Environment' },
];
export const SCAN_KINDS: Array<{ key: keyof StaticScan['hits']; label: string }> = [
  { key: 'files', label: 'Files' }, { key: 'programs', label: 'Programs' }, { key: 'network', label: 'Network' }, { key: 'environment', label: 'Environment' },
  { key: 'secrets', label: 'Secret places' }, { key: 'offLimits', label: 'Off-limits names' }, { key: 'obscure', label: 'Hidden or hard-to-read code' },
  { key: 'downloads', label: 'Code fetched when it runs' },
];

export const TAB_KEY = 'cw-mods-tab';
