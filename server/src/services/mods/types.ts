/**
 * The Mods window's shared types: Claude Code mods from the community catalogue and
 * Anthropic's directory, frozen at one exact commit, checked by an Opus review, then turned on per project. The web
 * window mirrors these in web/src/win/parts/mods.ts.
 */

/** One exact version of a mod's files: a folder of a GitHub repo at a commit. */
export interface Pin {
  /** 'owner/name' on GitHub. */
  repo: string;
  /** 40 hex. */
  commit: string;
  /** The folder in the repo: '.' for its root, else 'a/b' (no leading or trailing slash, no '..'). */
  path: string;
}

/** The community catalogue's reach grade: 0 draws only, 1 reads, 2 writes or runs, 3 network; null unknown. */
export interface Reach { level: 0 | 1 | 2 | 3 | null; name: string; labels: string[] }
export type CheckState = 'passed' | 'warnings' | 'failed' | 'unknown';

/** A row of the Find more list. */
export interface CatalogueRow {
  /** 'gh:<owner>/<name>:<path>' (path '.' for the root); stable across refreshes. */
  id: string;
  name: string;
  description: string;
  author: string | null;
  homepage: string | null;
  /** The exact version Install freezes, or null when it can't be installed (whyNot says why). */
  pin: Pin | null;
  stars: number | null;
  /** Anthropic's install count. */
  installs: number | null;
  /** ISO time of the repo's last push (community), else null. */
  updatedAt: string | null;
  reach: Reach | null;
  /** The community scan's `validate.status` ('unknown' for Anthropic-only rows). */
  check: CheckState;
  /** What it draws ('Pane' for a side pane), from the community scan. */
  draws: string[];
  /** The mod API calls the community scan found ($.fs.read, $.process.run, ...). */
  calls: string[];
  community: boolean;
  anthropic: { pluginId: string; marketplace: string } | null;
  license: string | null;
  archived: boolean;
  installable: boolean;
  whyNot?: string;
}

export interface SourceState {
  ok: boolean;
  /** Rows taken from it. */
  count: number;
  fetchedAt: number | null;
  /** Shown from an older copy because the latest read failed. */
  stale?: boolean;
  /** Plain words: why it couldn't be read (or why the older copy is shown). */
  why?: string;
}
export interface SourcesState { community: SourceState; anthropic: SourceState }

export type SortKey = 'name' | 'stars' | 'installs' | 'updated' | 'reach' | 'check';
export interface CatalogueQuery {
  text?: string;
  sort?: SortKey;
  dir?: 'asc' | 'desc';
  /** Reach levels to keep: '0'..'3' and 'unknown'. Empty or absent: all. */
  reach?: string[];
  check?: CheckState[];
  source?: 'all' | 'community' | 'anthropic';
  installed?: boolean;
  pane?: boolean;
  offset?: number;
  /** At most 200; default 100. */
  limit?: number;
}
export interface CataloguePage {
  total: number;
  offset: number;
  rows: Array<CatalogueRow & { installedKey: string | null }>;
  sources: SourcesState;
}

/** What the static scan found: hard facts that don't depend on the reviewer. */
export interface ScanHit { file: string; line: number; text: string }
export interface StaticScan {
  files: Array<{ path: string; bytes: number; text: boolean }>;
  textBytes: number;
  /** Each kind of reach the code shows signs of, with where (at most 20 hits each). */
  hits: {
    files: ScanHit[];
    programs: ScanHit[];
    network: ScanHit[];
    environment: ScanHit[];
    /** A secret path named in the code (secretPathsFor). */
    secrets: ScanHit[];
    /** An off-limits name named in the code (profile().offLimitsHosts). */
    offLimits: ScanHit[];
    /** eval, new Function, long encoded blobs, very long lines, binary files that aren't real pictures or fonts. */
    obscure: ScanHit[];
    /** Code fetched or installed at run time (npx, uvx, pip install, curl | sh, @latest, import of a URL): the frozen copy
     *  would not be what runs, so it is never turned on. */
    downloads: ScanHit[];
  };
  /** How many hits of each kind there were in all (hits keeps at most a few per file and a few dozen per kind). */
  counts: Record<keyof StaticScan['hits'], number>;
  /** Every file with a hit of each kind, however many hits there were. */
  hitFiles: Record<keyof StaticScan['hits'], string[]>;
}

/** `claude plugin validate --json`, cut to what the window and the reviewer use. */
export interface ValidateReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
  /** Claude Code's own notes: the calls and environment variables each module uses. */
  notes: string[];
}

/** One plain-words line about the calls a mod makes (plainCalls). */
export interface PlainCallLine { kind: 'reach' | 'spends' | 'quiet' | 'unknown'; text: string }
export interface PlainCalls { found: boolean; lines: PlainCallLine[] }
/** What `claude plugin details` said a mod adds to every session, read defensively; `parsed: false` means "cost not available". */
export interface PluginCost {
  parsed: boolean;
  /** The always-on estimate in tokens, or null when not read. */
  alwaysOn: number | null;
  /** '<' when Claude Code printed "< N", else '~'. */
  qualifier: '~' | '<';
  inventory: { skills: number; agents: number; hooks: number; mcp: number; lsp: number } | null;
  components: Array<{ name: string; alwaysOn: string; onInvoke: string }>;
  /** The Claude Code that printed it, kept beside the figure. */
  claudeVersion: string | null;
  /** The card's sentence, and the short chip for the lists. */
  line: string;
  chip: string;
  /** Not parsed: why, plain words. */
  why?: string;
}

export interface ReachVerdict { uses: boolean; what: string; why: string }
/** The Opus check's verdict, as its --json-schema asks for it (then reconciled with the scan). */
export interface Verdict {
  /** Two to four plain sentences: what it does and whether it is safe to turn on. */
  summary: string;
  recommendation: 'ok' | 'caution' | 'dont';
  reaches: { files: ReachVerdict; programs: ReachVerdict; network: ReachVerdict; environment: ReachVerdict };
  /** 'Nowhere off this computer', or which hosts and what is sent. */
  dataGoesTo: string;
  secrets: { touches: boolean; what: string };
  offLimits: { touches: boolean; what: string };
  /** How it changes what Claude sees or does (tool calls, prompts, permissions), plain words. */
  changesClaude: string;
  concerns: string[];
  /** How many of the mod's files the reviewer read. */
  filesRead: number;
  /** A side pane's minimum terminal width in columns, when it draws one and the code says; else null. */
  needsColumns: number | null;
  /** Set by reconcile: where the scan contradicted the reviewer (plain words). */
  disagreements?: string[];
}

export type JobStage = 'queued' | 'downloading' | 'checking' | 'reviewing' | 'ready' | 'failed' | 'cancelled';
export interface Job {
  id: string;
  kind: 'install' | 'update';
  rowId: string;
  name: string;
  /** The project Install was pushed in: its card shows there. */
  project: string;
  pin: Pin;
  stage: JobStage;
  startedAt: number;
  stageAt: number;
  /** A failed job: why, plain words. */
  error?: string;
  /** Set once frozen (ready). */
  key?: string;
  /** An update: the key it would replace. */
  fromKey?: string;
  /** At ready: what the window shows on the card. */
  verdict?: Verdict;
  turnOn?: { allowed: boolean; why?: string; warning?: string };
  /** An update: the files that changed. */
  changed?: { added: string[]; removed: string[]; changed: string[] };
  /** What it draws ('Pane' for a side pane), from the list, for the card's side-pane note. */
  draws?: string[];
  /** At ready: what the mod adds to every session and what its calls mean in plain words. */
  cost?: PluginCost;
  calls?: PlainCalls;
  /** Recorded when the job is made: Anthropic's list pinned this version (else it must be on the repo's own history). */
  pinnedByAnthropic?: boolean;
  /** The repo's default branch as the community list gave it (the history check's base), or null. */
  branch?: string | null;
}

export interface ModRecord {
  key: string;
  rowId: string;
  name: string;
  description: string;
  pin: Pin;
  /** Where the plugin's root is inside the frozen folder ('' for the folder itself): --plugin-dir gets store/<key>/<rootRel>. */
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
  turnOn: { allowed: boolean; why?: string; warning?: string };
  /** A mod frozen before it has no cost; its calls are read from the saved check when asked. */
  cost?: PluginCost;
  calls?: PlainCalls;
  /** An approved update replaced it: the newer key. Its files go once no running session has it loaded. */
  replacedBy?: string;
}

export type HistoryWhat = 'installed' | 'on' | 'off' | 'emergency-off' | 'refused' | 'updated' | 'declined' | 'restarted';
export interface HistoryEntry { at: number; what: HistoryWhat; key: string; name: string; detail?: string }

export interface Registry {
  version: 1;
  mods: Record<string, ModRecord>;
  jobs: Job[];
  /** Keyed by the project's real path. */
  projects: Record<string, { on: string[]; history: HistoryEntry[] }>;
}

/** What a launch of a project's session loads (Sessions.modsForLaunch). */
export interface LaunchMods { dirs: string[]; keys: string[]; refused: Array<{ key: string; name: string; why: string }> }

/** A mod as the window lists it. */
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
  turnOn: { allowed: boolean; why?: string; warning?: string };
  draws: string[];
  needsColumns: number | null;
  /** The projects it is on for (real paths). */
  onIn: string[];
  replacedBy?: string;
  /** The short cost chip's data. */
  cost?: PluginCost;
  /** For a mod that brings a language server, how much memory is free right now (its need is not measured), while the memory headroom check is on. */
  headroomNote?: string;
}
export interface MineState { mods: ModSummary[]; jobs: Job[] }

export interface SessionMods { tmux: string; sessionId: string; name: string; loaded: string[] }
export interface ProjectState {
  project: string;
  on: Array<ModSummary & { loadedIn: SessionMods[]; notLoadedIn: SessionMods[]; refused?: string }>;
  /** Approved mods not on here (for "Turn on for this project"). */
  available: ModSummary[];
  sessions: SessionMods[];
  history: HistoryEntry[];
  jobs: Job[];
  /** Emergency off: the sessions restarted. */
  restarted?: string[];
  /** Mods running sessions of this project still have loaded that aren't on here (turned off, or an older version). */
  lingering?: Array<ModSummary & { loadedIn: SessionMods[] }>;
}
export interface CheckDetail { record: ModRecord; scan: StaticScan; validate: ValidateReport; raw: string }

/** Runs `claude <args>` (tests replace it). */
/**
 * `sandbox`: run inside bubblewrap (services/mods/evalSandbox.ts) with `work` the only writable folder and `credentials` the one
 * login file shown, read-only. `leftover`: the run's process tree could not be seen to end.
 */
export type RunClaude = (args: string[], o?: { cwd?: string; timeoutMs?: number; input?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal; group?: boolean; sandbox?: { work: string; credentials: string | null } }) => Promise<{ code: number; stdout: string; stderr: string; leftover?: boolean }>;
