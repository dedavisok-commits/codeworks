import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import type { DB } from '../lib/db.js';
import type { MemoryEntry, Section } from '../services/newProject.js';

/**
 * The shape every server feature is written to. Types only, plus the few constants the
 * contract fixes; the loader that reads features (lane 1A) and the launch merge (lane 1C) build on these.
 *
 * A feature is one folder, server/src/features/<id>/ (both editions) or server/src/homeFeatures/<id>/ (the home edition
 * only), whose index.ts exports `feature: ServerFeature`. Found at start by discover.ts; nothing else lists it. Nothing
 * may run when its index module loads (no timers, files, database or network at import): only the parts below run, when
 * the loader calls them. The fixed lists it is held to are in rules.ts.
 */

/** The switch groups of Settings › Features, in the order they show. 'none': no switch, always on. */
export const FEATURE_GROUPS = ['safety', 'eng', 'edu', 'sess', 'serv', 'add', 'none'] as const;
export type FeatureGroup = (typeof FEATURE_GROUPS)[number];

/** Settings' words for each group. */
export const GROUP_LABELS: Readonly<Record<FeatureGroup, string>> = {
  safety: 'Safety',
  eng: 'Engineering',
  edu: 'Education',
  sess: 'Sessions and cost',
  serv: 'Server',
  add: 'Add-ons',
  none: 'Always on',
};

/** 'both': in the home and the clean edition. 'home': the home edition only (its folder is under homeFeatures/). */
export type FeatureEdition = 'both' | 'home';

/** A feature's id: its folder's name. Lower-case letters, digits and hyphens, 2 to 40 long, starting with a letter, and
 *  not one of rules.ts RESERVED_IDS. */
export const FEATURE_ID = /^[a-z][a-z0-9-]{1,39}$/;

/** What every feature declares: the same on the server and (through GET /api/features) on the web side. */
export interface FeatureDefinition {
  /** Its folder's name (FEATURE_ID). Also the key of its switch, its settings and the prefix of its tables. */
  id: string;
  /** Its name in Settings › Features and in Help, a few words. */
  title: string;
  /** One plain sentence under the title in Settings: what turning it on does. */
  description: string;
  group: FeatureGroup;
  edition: FeatureEdition;
  /**
   * The switch's starting state in each edition, until the owner changes it. Required unless group is 'none' (always
   * on), and must be left out then. Rules (the loader refuses a feature that breaks one, and says why):
   * - group 'safety': exactly { home: false, clean: true }.
   * - group 'edu': exactly EDU_DEFAULT (the Education group has one switch for all its features; GET /api/features
   *   computes `switchable: false` for them, the coder never sets it).
   * - edition 'home': group must be 'none' (a home-only feature has no switch).
   */
  defaultOn?: { home: boolean; clean: boolean };
  /** The Future ideas number it was built from, if any (for the plan and Help; never shown as a switch). */
  idea?: number;
  /**
   * Another feature's id this one is part of: it is on only while that one is on too (its own switch, or always on for
   * group 'none', and the other's switch), and goes off with it. Mobile test flows needs Android tools. The other feature
   * is never one that itself needs a third (one level only), and never this one.
   */
  needs?: string;
}

/** The Education group's one switch: on in the clean edition (a gift to a university, for students and teachers), off in
 *  the home edition. */
export const EDU_DEFAULT: Readonly<{ home: boolean; clean: boolean }> = { home: false, clean: true };

/** What a feature's code is handed besides Ctx: its own id, whether it is on now, and its own settings. */
export interface FeatureHandle<S = unknown> {
  readonly id: string;
  /** On now (its switch, or its group's for Education; always true for group 'none'). */
  isOn(): boolean;
  /** Its settings now: the saved value read through `settings.parse`, or `settings.defaults`. */
  settings(): S;
}

/** A feature's own settings: saved in the kv table under `feature:<id>:settings`, read and written through 1A's routes. */
export interface FeatureSettings<S> {
  defaults: S;
  /** The whole settings value from what was sent or saved: throws an Error whose message says plainly what is wrong. */
  parse(input: unknown): S;
}

/**
 * One place a feature keeps data, declared so Delete project and Take everything with me read one
 * list. A store that holds anything per project must say how to erase and export one project's part.
 */
export type FeatureStore = {
  /** Plain words, e.g. "Saved journal entries". */
  name: string;
  where: 'db' | 'kv' | 'files';
  /** Drop what is past its keeping time. Returns how many items went. Called by the hourly prune (absent: kept until erased). */
  prune?(ctx: Ctx, now: number): number | Promise<number>;
} & (
  | {
      perProject: true;
      /** Remove everything this store holds for the project folder (absolute path). Must not fail when there is nothing. */
      eraseProject(ctx: Ctx, projectPath: string): void | Promise<void>;
      /** Delete project runs this store's eraseProject after every other store's: other stores' erase steps still need what it holds (the database logins). */
      eraseLast?: boolean;
      /** What Delete project's preview says beside this store, when erasing it does more than remove records (it is shown as written). */
      eraseNote?: string;
      /** The project's part as files for the export, paths relative to the feature's own export folder. */
      exportProject(ctx: Ctx, projectPath: string): ExportFile[] | Promise<ExportFile[]>;
    }
  | { perProject: false; /** Why nothing in it belongs to one project. */ whyNotPerProject: string }
);

export interface ExportFile { path: string; data: string | Uint8Array }

/* ------------------------------------------------ Launch parts (F4) ------------------------------------------------ */

/** What a launch part is told about the start (lane 1C fills it in sessions.ts). */
export interface LaunchInput {
  sessionId: string;
  /** The folder Claude starts in (absolute). */
  cwd: string;
  /** The project folder it belongs to (absolute), or null for a folder session. */
  project: string | null;
  kind: 'project' | 'folder';
  /** '1' Main, '2' claude2. */
  account: '1' | '2';
  resume: boolean;
  /** A restart, move or Restart with Bypass of a running session. */
  restart: boolean;
  coordinator: boolean;
  /**
   * This feature's value from the New session dialog's row (POST /api/sessions body.parts[id], at most
   * rules.ts LAUNCH_OPTIONS_MAX as JSON); validate it yourself. It reaches the browser again: never a secret.
   */
  options: unknown;
  /** On a restart: what this part returned as `carry` at the previous launch (LaunchInfo.parts[id]). Never a secret. */
  carried: unknown;
}

/**
 * What one feature adds to one launch. Every field is optional; null or {} adds nothing. A piece that breaks a rule of
 * rules.ts (launchPieceProblems: refused flags, settings keys, environment names) is skipped whole.
 */
export interface LaunchPiece {
  /** Extra `claude` arguments, placed before the prompt's `--`. None of rules.ts REFUSED_FLAGS (in `--x y` or `--x=y` form). */
  args?: string[];
  /** Extra environment (tmux -e), names not refused by rules.ts envNameProblem. Values show in `ps`: never a secret, only a
   *  path to a file holding one. Two features setting one name: the first A to Z keeps it (a cw_launch_conflict event). */
  env?: Record<string, string>;
  /** Merged into the session's one settings file (--settings): objects merge, arrays join without repeats. None of
   *  rules.ts REFUSED_SETTINGS (no hooks, no env, no allow rules, nothing about sign-in). */
  settings?: Record<string, unknown>;
  /** A paragraph added to the appended system prompt, after CodeWorks' own notes. */
  promptNote?: string;
  /** Claude Code plugin folders (absolute), one --plugin-dir each. */
  pluginDirs?: string[];
  /** Folders outside the project Claude may use (absolute): 'write' becomes --add-dir; 'read' a read-only allow rule. */
  dirs?: Array<{ path: string; access: 'read' | 'write' }>;
  /** JSON-safe value saved with the launch and handed back as `carried` on restart. Reaches the browser: never a secret. */
  carry?: unknown;
  /**
   * Ask for Claude Code's own telemetry (OpenTelemetry), sent only to this CodeWorks on the loopback address. Honoured for
   * the feature `usage-ledger` alone (telemetry.ts TELEMETRY_FEATURE); another feature's piece with it is skipped whole. The
   * piece names no variable and no command: the merge itself adds the fixed endpoint, the exporters, the switches that keep
   * prompts and tool content off, and the headers helper that reads the session's key file.
   */
  telemetry?: true;
}

/* ------------------------------------------------ New project parts ------------------------------------------------ */

/** What a New project part is told: where the plain project goes, its name, and this feature's value from the dialog's row. */
export interface NewProjectInput {
  /** The project root the folder goes in (absolute, real). */
  root: string;
  name: string;
  /**
   * This feature's value from the New project dialog's row (POST /api/projects/new body.parts[id], at most
   * rules.ts LAUNCH_OPTIONS_MAX as JSON); validate it yourself. It is never a secret.
   */
  value: unknown;
}

/**
 * What one feature adds to one new plain project. Every field is optional. Merged A to Z by feature id: files and memories
 * join, notes join under Project notes, and for `claudeMd`, `prompt` and `commitMessage` the first feature wins.
 */
export interface NewProjectPiece {
  /**
   * Files for the first commit by path from the project's top (folders are made; no `..`, no `.git`, not CLAUDE.md, no
   * links; at most services/../lib/safeTree.ts TREE_LIMITS). Written into the new folder before `git add`.
   */
  tree?: Record<string, string>;
  /** Builds the project's CLAUDE.md in place of the default builder; given the sections the person ticked. */
  claudeMd?: (name: string, chosen: Section[], notes: string) => string;
  /** Text added under "Project notes" in the CLAUDE.md the default builder writes. */
  notes?: string;
  /** Memory entries for the project, in Claude Code's memory folder. */
  memories?: MemoryEntry[];
  /** The first message of the session, when the person typed none. */
  prompt?: string;
  /** The first commit's message. */
  commitMessage?: string;
  /** Runs once the project is made (and committed); a throw is reported as a warning, never undoes the project. */
  after?(dir: string): void | Promise<void>;
}

/* --------------------------------------------------- The feature --------------------------------------------------- */

/**
 * index.ts of a feature folder: `export const feature: ServerFeature<MySettings> = { ...definition, ...parts }`.
 * Every part is optional. Methods (not arrow properties), so a feature with its own settings type still fits the
 * loader's list.
 */
export interface ServerFeature<S = unknown> extends FeatureDefinition {
  /**
   * Its HTTP routes, registered once at start whether it is on or not; while it is off the loader answers every one of
   * them 404 before the handler runs. Its own route file(s) in its folder, never routes/v2.ts or routes/mod.ts. Every
   * route is /api/<id>, /api/<id>/... or POST /api/mod/<id>/<verb> (rules.ts routeProblem); the loader adds the hook-key
   * and running-session check to the /api/mod/ ones itself. It only declares routes: nothing else may happen in it. A
   * feature with a refused or already-taken route is not loaded.
   */
  routes?(app: FastifyInstance, ctx: Ctx, f: FeatureHandle<S>): Promise<void>;
  /** Its background work: started when the feature is (or is turned) on; the function it returns stops it when turned off. */
  service?(ctx: Ctx, f: FeatureHandle<S>): () => void | Promise<void>;
  /**
   * Its tables: CREATE TABLE IF NOT EXISTS f_<id with - as _>__<name> ... (two underscores before the name), and addColumn
   * for later columns. Run at every start, on or off, so saved data stays readable. Never drops or renames a table or
   * column. If it throws, the feature is not loaded (no routes, no service) and the reason is listed.
   */
  migrate?(db: DB): void;
  /**
   * For a bridge route whose body names its session somewhere other than `sessionId` (an OpenTelemetry export carries it as an
   * attribute): returns the session id the body claims ('' for none). The loader then does the same checks it does for a
   * `sessionId` (the pane's key must be that session's, and CodeWorks must have started it, running here). Called with the
   * parsed body, inside a try: a throw counts as no claim. Return at most 64 characters; the loader cuts it there.
   */
  modClaimedSession?(body: unknown): string;
  /**
   * Its bridge routes answer a call with no good key (401) without counting it in Claude Code's hearing figures ("calls
   * refused for a wrong key"); the loader keeps a count of its own (loader.ts quietRefusals). For a route that programs other
   * than Claude Code's hooks and mod may call, such as an OpenTelemetry export that a session's child programs inherit.
   */
  modQuietRefusals?: true;
  settings?: FeatureSettings<S>;
  stores?: FeatureStore[];
  /** Its part of every new session's launch while it is on (lane 1C). Throwing or timing out (5 s) adds nothing. */
  launch?(input: LaunchInput, ctx: Ctx, f: FeatureHandle<S>): LaunchPiece | null | Promise<LaunchPiece | null>;
  /**
   * Its part of a new plain project (POST /api/projects/new), asked only while it is on and only when the New project
   * dialog sent a value for it (its slot row `newProject.row`). Its time limit is the loader's step limit. A part that throws
   * stops the creation before anything is made, with its message (a person picked this; a blank project instead would be
   * the wrong thing). Android apps get no parts.
   */
  newProject?(input: NewProjectInput, ctx: Ctx, f: FeatureHandle<S>): NewProjectPiece | null | Promise<NewProjectPiece | null>;
}
