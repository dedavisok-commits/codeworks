import type { ComponentType } from 'react';
import type { editor as MonacoTypes } from 'monaco-editor';
import type { CwEvent, ProjectInfo, SessionView } from '../lib/types';

/** The diff editor a `changes.diff` entry is handed (a type only: nothing of Monaco is loaded by this file). */
export type MonacoDiffEditor = MonacoTypes.IStandaloneDiffEditor;
/** What an open text diff in the Changes window shows (slot `changes.diff`). */
export interface ChangesDiff { path: string; from?: string; hash?: string; staged: boolean; original: string; modified: string }

/**
 * The shape every web feature is written to. Types only; the slots that draw
 * these (lane 1B) and the switch state (lane 1A) build on them.
 *
 * A web feature is one folder, web/src/features/<id>/ (both editions) or web/src/homeFeatures/<id>/ (home only), whose
 * index.ts or index.tsx exports `feature: WebFeature`. all.ts finds them with Vite's import.meta.glob; nothing else
 * lists them, and nothing may run when the module loads. Its id is the id of its server definition
 * (server/src/features/<id>/index.ts), which is where its title, group, edition and defaults are declared: the web side
 * learns them, and whether it is on, from GET /api/features.
 */

/** What GET /api/features says about one feature (lane 1A's route; the definition plus its state now). */
export interface FeatureInfo {
  id: string;
  title: string;
  description: string;
  group: 'safety' | 'eng' | 'edu' | 'sess' | 'serv' | 'add' | 'none';
  edition: 'both' | 'home';
  /** On now. */
  on: boolean;
  /** It has a switch of its own (false for group 'none', and for Education, whose one switch is the group's). Computed by
   *  the server, never set in a feature's code. */
  switchable: boolean;
  /** Why the server refused to load it (then it is off and has no switch), if it did. */
  problem?: string;
  /** On, but its background work didn't start: why. The switch stays on; turning it off and on tries again. */
  notRunning?: string;
  /** The feature it is part of (server/src/features/types.ts needs): off, and not listed in Settings, whenever that one is off. */
  needs?: string;
}

/** What a window a feature adds is handed (the same as every window body, web/src/win/views.tsx ViewBody). */
export interface WindowProps { session: SessionView; scale: number; winId: string }

/**
 * Every slot: a named spot on a screen where features add themselves, and what each slot hands its entries. A slot
 * draws only the entries of features that are on. Names are `<screen>.<spot>`.
 */
/** First values a New session row may put into the dialog's boxes (slot newSession.row `fill`). */
export interface NewSessionFill { model?: string; mode?: string; effort?: string; prompt?: string; name?: string }

/** First values a recipe may put into the Add connector form (slot connectors.start `fill`). Never a secret value: secret rows come with names and empty values. */
export interface ConnectorFill {
  name: string; scope: 'user' | 'local' | 'project'; type: 'stdio' | 'http'; commandLine: string; url: string; project: string;
  secretRows: Array<{ kind: 'env' | 'header'; name: string }>;
  /** True when the recipe has secret rows (a key). The dialog then blocks project scope, whose file is shared, while those rows are there. */
  fromKeyRecipe?: boolean;
}

export interface SlotProps {
  /** Top bar, right side, among the alert buttons (before the usage meters). */
  'topbar.item': Record<string, never>;
  /** Home: one project's row, after its own buttons. */
  'home.projectRow': { project: ProjectInfo };
  /** Home: one session's row, after its own buttons. */
  'home.sessionRow': { session: SessionView };
  /** Home: a card of its own, below the project list. */
  'home.card': Record<string, never>;
  /**
   * New session dialog: a row of its own, above Start. An entry with `order` below 0 is drawn at the top of the dialog (after the
   * folder) instead, for a row that fills the boxes below it. `fill(null)` puts back what the last fill replaced (for the boxes the person has not changed since). `fill(f)` puts first values into the dialog's own boxes (model, mode,
   * effort, first message, name), which stay editable: it starts nothing and never sets Bypass (the dialog ignores a
   * bypassPermissions mode), and with Coordinator ticked the model is left alone. `coordinator`: whether Coordinator is ticked. `boxes`: the model, mode, effort, first message and name as they are now (read only).
   * `value` is this feature's part of the start
   * (POST /api/sessions body.parts[featureId], handed to its launch part as LaunchInput.options); undefined until set.
   */
  'newSession.row': { project: string | null; folder: string | null; value: unknown; setValue(v: unknown): void; fill?(f: NewSessionFill | null): void; coordinator?: boolean; boxes?: NewSessionFill };
  /**
   * New project dialog (plain projects only): a row of its own, after the folder fields. `value` is this feature's part of the
   * start (POST /api/projects/new body.parts[featureId], handed to its server `newProject` part as NewProjectInput.value);
   * undefined until set, and setting it to undefined takes the part out again.
   */
  'newProject.row': { root: string; name: string; value: unknown; setValue(v: unknown): void };
  /**
   * Control page, Connectors card, the Add connector dialog: a row of its own at the top, above the Name box. `fill(f)` puts
   * first values into the form's own boxes (they stay editable); it adds nothing: the form's Preview and Apply do that.
   */
  'connectors.start': { fill(f: ConnectorFill): void };
  /** Changes window: a tab of its own beside Changes and Files. */
  'changes.tab': { cwd: string; session: SessionView };
  /** Changes window: a banner above the list of changed files. */
  'changes.banner': { cwd: string; session: SessionView };
  /**
   * Changes window: a strip above an open text diff (the Changes or Commits tab). `diff` is what the diff shows: the file's
   * path from the repo's top (`from` its old name), a commit's `hash` or the uncommitted changes (`staged` or not), and both
   * texts; `editor` is the diff editor showing it (Monaco's, read-only), for the entry's own line marks and clicks.
   * An entry may only add decorations and listen to mouse events on it: it never changes the editor's options or models,
   * and disposes everything it adds when it goes.
   */
  'changes.diff': { cwd: string; session: SessionView; diff: ChangesDiff; editor: MonacoDiffEditor };
  /** Changes window: a button beside Commit. `files`: the paths (from the repo's top) the commit would take. */
  'changes.commitAction': { cwd: string; session: SessionView; files: string[] };
  /**
   * Changes window, Restore points tab: a section of its own above the list of points (shown while the project can
   * have points). `folder`: the project folder; `seq` goes up each time the tab reloads its list; `reload()` asks it to.
   */
  'restore.section': { folder: string; seq: number; reload(): void };
  /**
   * Changes window, Restore points tab: a section of its own in the view of the point picked (under its heading). `point` is
   * that point; `seq` and `reload` as in restore.section.
   */
  'restore.point': { folder: string; point: { id: string; at: number; reason: string; text: string }; seq: number; reload(): void };
  /** Tools & connectors window: a section of its own. */
  'tools.section': { session: SessionView };
  /** Error inbox window: a button in its button row. */
  'errors.button': { session: SessionView; project: string | null };
  /** Up next window: a section of its own. */
  'upnext.section': { session: SessionView; project: string };
  /** Rules & memory window: a block of its own. */
  'rules.block': { session: SessionView; project: string };
  /** Browser window: a button in its toolbar (`win` is the window's id; the window's page key is `<session id>:<win>`). */
  'browser.button': { session: SessionView; win: string };
  /** Mods window: a tab of its own. */
  'mods.tab': { session: SessionView; project: string };
  /** Plan window: a tab of its own. */
  'plan.tab': { session: SessionView; project: string };
  /** Status & helpers window: a section of its own. */
  'status.section': { session: SessionView };
  /** To-do & plan window: a section of its own. */
  'todo.section': { session: SessionView };
  /** Preview window: a button in its toolbar. `url`: the address shown now, or null. */
  'preview.button': { session: SessionView; url: string | null };
  /** Dev Console window: a tab of its own. */
  'devconsole.tab': { session: SessionView; project: string };
  /** Conversation window: a card in the row of cards at its top (where question and approval cards show). */
  'conversation.topCard': { session: SessionView };
  /**
   * Conversation window: after a question Claude asked, on its "You answered" row, once it has an answer. `ask.options` are
   * the options the question offered (when the log had them). It sits beside the answer, never in the question card.
   */
  'conversation.answer': { session: SessionView; ask: { question: string; header?: string; answer: string; options?: Array<{ label: string; description?: string }> } };
  /** Conversation window: an item in its header, before the menu. */
  'conversation.header': { session: SessionView };
  /** Conversation window: a thin strip under the header. */
  'conversation.strip': { session: SessionView };
  /**
   * Interview me dialog: a row of its own, above Start. `value` is this feature's part of the start
   * (POST /api/interviews body.parts[featureId]); undefined until set. `idea` and `setIdea` are the dialog's idea box.
   */
  'interview.row': { project: string; idea: string; setIdea(v: string): void; value: unknown; setValue(v: unknown): void };
  /** Interview window: a block in the card shown when the spec is finished, beside Send to planning. `specPath` is relative to the project. */
  'interview.finished': { session: SessionView; specPath: string };
  /** Timeline & notes window: the row for one event of a kind the entry names in `kinds`. */
  'timeline.row': { session: SessionView; event: CwEvent };
  /** The worksheet's tab in the bottom bar: a small badge after its name. */
  'worksheet.tab': { session: SessionView };
  /**
   * Settings › Features: the feature's own card, under its switch, shown while it is on. `value` is its settings now;
   * `save` sends the whole new value (PUT /api/features/<id>/settings) and gives the server's plain error, or null.
   */
  'settings.card': { value: unknown; save(next: unknown): Promise<string | null> };
  /** Activity page, System pane: a card of its own, after the pane's own cards (draw it with style gridColumn 1 / -1 for the full width). */
  'system.card': Record<string, never>;
}
export type SlotName = keyof SlotProps;
/** The slots whose entries are tabs (each entry's label is its tab's name). */
export const TAB_SLOTS: ReadonlySet<SlotName> = new Set<SlotName>(['changes.tab', 'mods.tab', 'plan.tab', 'devconsole.tab']);

/** One thing a feature adds to one slot. */
export interface SlotEntry<K extends SlotName> {
  slot: K;
  /** A few words: the tab's name in a tab slot, and the line in Help's automatic "What plugs in here" list. */
  label: string;
  /** Lower comes first; ties go A to Z by feature id. Default 100. */
  order?: number;
  render: ComponentType<SlotProps[K]>;
  /** 'timeline.row' only: the event kinds this entry draws (`kind` of CwEvent). */
  kinds?: string[];
  /** Opt in: still drawn while the Projector layout is presenting. Without it a slot entry is not drawn then, since an entry may name other sessions or projects. Set it only on an entry that shows nothing but the presented session's own things. */
  presentSafe?: boolean;
}
export type AnySlotEntry = { [K in SlotName]: SlotEntry<K> }[SlotName];

/** index.ts(x) of a web feature folder: `export const feature: WebFeature = { id, slots, views }`. */
export interface WebFeature {
  /** Its folder's name, and its server definition's id. */
  id: string;
  slots?: AnySlotEntry[];
  /**
   * The window kinds it adds, by kind. Each kind also has its line in the window list (lane 1B's data file, A to Z by
   * label) and a Help topic of the same id (`kind: window`, no manifest line needed).
   */
  views?: Record<string, ComponentType<WindowProps>>;
}
