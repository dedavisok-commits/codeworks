// Mirrors server/src/lib/events.ts and server/src/lib/state.ts.
export interface CwEvent {
  id: number;
  ts: number;
  session_id: string;
  project: string;
  agent: string;
  kind: string;
  summary: string;
  payload: unknown;
}
export type SessionStatus = 'working' | 'needs_input' | 'idle' | 'done' | 'failed';
/** A running helper; description is the task Claude gave it ('' until CodeWorks has seen it). */
export interface SubagentInfo {
  id: string;
  type: string;
  description: string;
  startedAt: number;
  activity: string;
}
export interface SessionView {
  id: string;
  tmux?: string;
  project: string;
  cwd: string;
  name?: string;
  model?: string;
  permissionMode?: string;
  bypassAvailable?: boolean;
  effortAtStart?: string;
  /** Started with "Interview me": the idea and the spec file Claude keeps (absolute path). */
  interview?: { idea: string; spec: string; /** Right-sized specs: quick or full; left out = standard */ size?: 'quick' | 'standard' | 'full'; /** Explain it back: this interview asks about a diff and `spec` is the report */ mode?: 'explain'; diff?: string };
  /** A Claude session opened it (server: SessionView.helper): who did, whether it became the owner's, and when CodeWorks closed it. */
  helper?: { of: string; kept?: true; closedAt?: number; was?: string };
  /** Closed to give its memory back, conversation kept on disk (features/sleep/): `at` when, `auto` the timer did it. Left out for a session that runs or ended. */
  asleep?: { at: number; auto?: true };
  status: SessionStatus;
  since: number;
  activity: string;
  needs?: {
    kind: string;
    message: string;
    tool?: string;
    detail?: string;
    at: number;
  };
  lastError?: { message: string; at: number; type?: string };
  subagents: SubagentInfo[];
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cacheRead: number;
    cacheCreate: number;
    contextTokens: number;
    contextWindow?: number;
    at: number;
  };
  tasks: Array<{ id: string; subject: string; status: string }>;
  startedAt: number;
  lastEventAt: number;
  source: 'codeworks' | 'external';
  /**
   * Its step checklist (absolute path), for a session CodeWorks started: <project>/.codeworks/task-<id>.md in a project,
   * so it says which project the session was started in (parts/folderBrowser.ts launchFolderOf).
   */
  taskFile?: string;
  /** It works in its own copy of its project (server features/own-copies/copies.ts): a git worktree on its own branch. */
  ownCopy?: { name: string; path: string; project: string; branch: string; base: string };
  /** The box it runs on (Settings › Other boxes id); absent means this server itself. Its project is then '<box id>:<name>'. */
  host?: string;
  /** The Claude account it runs on (server services/accounts.ts): '2' claude2; absent means Main. */
  account?: '1' | '2';
  /** Its box couldn't be reached at the last check: the session is left as it was, not taken for ended. */
  hostDown?: boolean;
  /** Marked ended because its tmux session vanished: the time of that check, shared by every session that check ended. */
  vanishedAt?: number;
  /** Lost with its tmux session (the vanish above): when, and what it was doing (its status just before it was marked ended). Unlike vanishedAt it survives Got it; cleared when it runs again, is linked back, or the Recovery screen is dismissed (features/recovery/). */
  lost?: { at: number; was: string };
  /** What CodeWorks last launched it with (server/src/services/sessions.ts › LaunchInfo); absent for one it didn't start. */
  launch?: {
    cwd?: string;
    effort?: string;
    remoteControl?: boolean;
    coordinator?: boolean;
    parts?: Record<string, { options?: unknown; carry?: unknown }>;
  };
  /** The effort level it last ran at: what its hook events last reported, or what the window's Effort menu last set. */
  effortNow?: string;
  /** Started by CodeWorks' own automatic tests, in the test project (lib/testRuns.ts says where it is left out). */
  test?: boolean;
  /** Hidden from the lists, tabs and alerts by the owner, the session itself or its folder (server services/sessions.ts); the session keeps running. */
  hidden?: boolean;
  /** When Claude last finished a turn, and when Ask Claude last recorded an answer from it (server's clock; parts/unseen.ts). */
  turnEndedAt?: number;
  answeredAt?: number;
  /** The main thread's tool call running now and when it started; a question's first question (server's lib/state.ts). */
  running?: { summary: string; at: number; id?: string; question?: string };
  /**
   * Handoff in one flow (server's routes/handoffs.ts): the handoff file CodeWorks asked it to write (full path), when it
   * asked, when the file appeared, and the session started from it.
   */
  handoff?: {
    file: string;
    askedAt: number;
    writtenAt?: number;
    next?: string;
    mode?: 'fresh' | 'new';
    /** The cold-start check's findings for the file as it is now (features/handoff-check/). */
    check?: { mtime: number; size: number; at: number; blocks: string[]; warns: string[]; override?: true; fixAts?: number[] };
    fresh?: {
      state: 'waiting' | 'clearing' | 'done' | 'failed';
      at: number;
      why?: string;
      waiting?: 'draft' | 'dialog' | 'input';
    };
  };
}
/** Context gauge (mirrors server/src/services/contextGauge.ts). */
export type ContextZone = 'green' | 'yellow' | 'red' | 'unknown';
export interface ContextLive {
  id: string;
  tokens: number | null;
  window: number | null;
  threshold: number | null;
  thresholdExact: boolean;
  autoCompact: boolean;
  percent: number | null;
  zone: ContextZone;
  at: number;
  compactedAt: number | null;
}
export interface ContextDetail {
  live: ContextLive | null;
  history: Array<{ t: number; tokens: number }>;
  compactions: Array<{ t: number; trigger: string }>;
  turnsLeft: number | null;
  perTurn: number | null;
  breakdown: {
    at: number;
    rows: Array<{ name: string; kind: string; tokens: number }>;
    groups: {
      instructions: number;
      tools: number;
      files: number;
      conversation: number;
      free: number;
      reserved: number;
    };
  } | null;
}
export interface AgentRecord {
  id?: string;
  pid?: number;
  cwd?: string;
  kind?: string;
  startedAt?: number;
  sessionId?: string;
  name?: string;
  state?: string;
  status?: string;
  waitingFor?: string;
}
/** "Can CodeWorks hear Claude?" (mirrors server/src/services/hearing.ts HearingState). */
export type HearingKey = 'match' | 'wrong' | 'missing' | 'unreadable';
export interface HearingState {
  at: number;
  ok: boolean;
  problems: Array<{ code: string; text: string }>;
  since: number | null;
  hooks: { found: number; missing: string[] };
  settingsKey: HearingKey;
  fileKey: HearingKey | 'none';
  keyFile: string | null;
  otherPorts: number[];
  port: number;
  refused: {
    hooks: number;
    bridge: number;
    recent: number;
    recentSince: number | null;
    lastAt: number | null;
    sessions: string[];
  };
}
/** "May be stuck" (mirrors server/src/services/stuck.ts): the signs each working session shows, by session id. */
export type StuckKind =
  | 'quiet'
  | 'failing'
  | 'retrying'
  | 'over'
  | 'stop';
export interface StuckSign {
  kind: StuckKind;
  text: string;
  since: number;
  key: string;
  /** stop: the bottom of Claude's screen, masked line by line on the server. */
  screen?: string;
  /** stop: the prompt atlas row it is; absent for a screen nobody listed. */
  row?: string;
}
export interface StuckState { at: number; sessions: Record<string, StuckSign[]> }
/** One session's heard times (mirrors server/src/services/hearing.ts SessionHearing). */
export interface SessionHearing {
  hookAt: number | null;
  bridgeAt: number | null;
  hookRefusedAt: number | null;
  bridgeRefusedAt: number | null;
  flag: { which: 'hooks' | 'bridge'; why: 'refused' | 'silent'; text: string } | null;
}
export interface Health {
  startedAt: number;
  hookEvents: number;
  lastHookAt: number;
  wsClients: number;
  termClients: number;
  lastError: { message: string; at: number } | null;
}
export interface Settings {
  projectRoots: string[];
  theme: 'dark' | 'light';
  fontSize: number;
  fontFamily: string;
  linkTarget: 'window' | 'tab';
  copyOnSelect: boolean;
  /** Ctrl+V in the Terminal window: 'paste' pastes the PC's clipboard (the default), 'key' sends it to the program. Absent from older servers. */
  terminalCtrlV?: 'paste' | 'key';
  sounds: boolean;
  notifications: boolean;
  hostname: string;
  uiScale?: number;
  remoteControl?: boolean;
  coordinator?: boolean;
  allowBypass?: boolean;
  defaultMode?: string;
  defaultModel?: string;
  defaultEffort?: string;
  snippets: Array<{ name: string; text: string }>;
  /** Where New project › Android app makes apps (default ~/projects); usable only inside a project root. */
  androidRoot: string;
  /** Other boxes on the LAN (Settings › Other boxes; changed only through PUT /api/boxes). Absent from older servers. */
  boxes?: BoxBrief[];
  /** The first-run tour was finished or skipped (set once; absent from older servers). */
  tourDone?: boolean;
}
/** What the web app reads of a box in Settings (server/src/services/remote/boxes.ts Box has more). */
export interface BoxBrief {
  id: string;
  label: string;
  hasSnap?: boolean;
}
export interface ProjectInfo {
  name: string;
  path: string;
  root: string;
  branch?: string;
  dirty?: number;
  lastActivity?: number;
  phase?: string;
  focus?: string;
  blockers?: string;
  plan?: {
    done: number;
    total: number;
    percent: number;
    file: string;
    items: Array<{ text: string; done: boolean; section?: string }>;
    sections: Array<{ name: string; done: number; total: number }>;
  };
}
/**
 * One subfolder in the folder browser (GET /api/folders, mirrors the server's folder listing). Folders only, never
 * files. The server decides every lock and whether a folder can be picked; the web keeps no list of its own.
 */
export interface FolderEntry {
  name: string;
  path: string;
  hidden: boolean;
  /** Why it can't be opened or picked, in plain words (it holds logins or keys, another user's folder, ...). */
  locked?: string;
  /** CodeWorks can't open it: the name of the user it belongs to. */
  noAccess?: string;
  /** A link to a folder: where it really is (opening it goes there). */
  link?: string;
  /** A plain note about the drive it is on, e.g. "separate drive, not covered by snapshots". */
  mount?: string;
  /** The project's name, when it is a project folder. */
  project?: string;
  /** A session can be started in it; when not, pickWhy says why. */
  pickable: boolean;
  pickWhy?: string;
}
/** One folder's listing (GET /api/folders?path=&hidden=). `path` is the real path the server resolved. */
export interface FolderListing {
  path: string;
  parent: string | null;
  home: string;
  entries: FolderEntry[];
  /**
   * total: the folders found (when reading stopped early, only those found before it stopped). truncated: not every
   * folder is shown (more than the 2,000 sent, or reading stopped early). capped: reading stopped at the 50,000-item cap,
   * so some folders were never read and total is only a lower bound. partial: reading ran out of time.
   */
  total: number;
  truncated: boolean;
  capped: boolean;
  partial: boolean;
  /** The listed folder itself: can a session start here, and is it a project folder (or inside one). */
  here: {
    pickable: boolean;
    pickWhy?: string;
    kind: 'project' | 'folder';
    project?: string;
  };
}
/** A folder a session was started in (GET /api/folders/recent), newest first; missing folders are dropped. */
export interface RecentFolder {
  path: string;
  at: number;
  project?: string;
  pickable: boolean;
  pickWhy?: string;
}
/** The browser's Quick access (GET /api/folders/places). */
export interface FolderPlaces {
  home: string;
  quick: Array<{ label: string; path: string }>;
  recent: RecentFolder[];
}
/** A phone adb can see (mirrors server/src/services/android: `ctx.snapshot.android`). Every text field comes from the phone. */
export interface AndroidDevice {
  serial: string;
  state: string;
  model?: string;
  product?: string;
  device?: string;
  transportId?: string;
  /** Connected over Wireless debugging (the serial is ip:port or an mDNS name). */
  wireless: boolean;
  /**
   * Marked as the test phone (the spare that stays plugged in): Uninstall and Clear app data are allowed on it, app
   * sessions may use it, and it never lights the red Debugging ON badge. Missing from an older server: not marked.
   */
  testPhone?: boolean;
  /**
   * Which phone it is, when the server has read it: a real phone's own serial number (ro.serialno, the same over USB
   * and Wi-Fi), or `avd:<AVD name>` for an emulator. Not the adb serial.
   */
  phoneId?: string;
}
export interface AndroidSnapshot {
  devices: AndroidDevice[];
  at?: number;
}

/** Temp space (mirrors server/src/services/tempSpace.ts): how full /tmp is against the owner's limit, and who holds it. */
export interface TempLimit {
  source: 'quota' | 'filesystem';
  bytes: number;
  used: number;
  percent: number;
  files?: number;
  fileLimit?: number;
  note?: string;
}
export interface TempItem {
  path: string;
  bytes: number;
  files: number;
  newest: number;
  inside?: TempItem[];
}
export interface TempSession {
  id: string;
  slug: string;
  project: string | null;
  bytes: number;
  files: number;
  newest: number;
  ended?: boolean;
}
export type TempFolder = TempSession & { folder: string };
export interface TempPattern {
  pattern: string;
  count: number;
  dirs: number;
  bytes: number;
  files: number;
  newest: number;
}
export interface TempState {
  at: number;
  walkedAt: number;
  walking: boolean;
  took?: number;
  limitError?: string;
  walkError?: string;
  error?: string;
  root: string;
  base: string;
  limit: TempLimit | null;
  seen: number;
  unseen: number;
  sessions: TempSession[];
  projects: Array<{
    path: string;
    name: string;
    bytes: number;
    sessions: number;
  }>;
  loose: { bytes: number; count: number; patterns: TempPattern[]; more: number };
  system: { bytes: number; count: number };
  shared: { bytes: number; files: number };
}
/** The Temp space list (mirrors server/src/services/tempList.ts): every session folder across all projects, biggest first. */
export type TempRowState = 'running' | 'idle' | 'ended' | 'unsure';
export interface TempRequest {
  state: 'waiting' | 'sent' | 'failed';
  at: number;
  hold?: import('../win/parts/upNext').Hold | null;
  open?: true;
}
export interface TempRow {
  id: string;
  slug: string;
  folder: string;
  project: string | null;
  projectName: string | null;
  bytes: number;
  files: number;
  newest: number;
  state: TempRowState;
  doing?: 'working' | 'asking' | 'failed';
  name?: string;
  hidden?: true;
  handsOff?: 'desk' | 'test';
  can: boolean;
  /** `later`: its folder may be removed, but the request names only so many at a time and this one is past them (web tempList.ts). */
  instead?: {
    id: string;
    name: string;
    removable: boolean;
    inDays?: number;
    request?: TempRequest;
    later?: true;
  };
  why?: string;
  request?: TempRequest;
}
export interface TempList {
  at: number;
  rows: TempRow[];
  likely: Array<{ pattern: string; project: string }>;
  boxes: number;
}
export interface TempDetail {
  state: TempState;
  session: (TempFolder & { items: TempItem[] }) | null;
  mine: TempFolder[];
  removable: TempFolder[];
  endedDays: number;
  looseItems: TempItem[];
}
