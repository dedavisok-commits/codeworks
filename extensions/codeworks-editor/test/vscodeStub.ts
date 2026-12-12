// A hand-made stand-in for the editor API, just big enough for src/extension.ts. Tests drive it through `stub`.
type Listener<T> = (e: T) => unknown;

export class EventEmitter<T> {
  listeners: Listener<T>[] = [];
  event = (l: Listener<T>) => { this.listeners.push(l); return { dispose: () => { this.listeners = this.listeners.filter((x) => x !== l); } }; };
  fire(e: T) { for (const l of [...this.listeners]) l(e); }
}

export class Position { constructor(public line: number, public character: number) {} }
export class Range {
  constructor(public start: Position, public end: Position) {}
  get isEmpty() { return this.start.line === this.end.line && this.start.character === this.end.character; }
}
export class Selection extends Range {}
export class Uri {
  constructor(public scheme: string, public fsPath: string) {}
  static file(p: string) { return new Uri('file', p); }
}
export class Location { constructor(public uri: Uri, public range: Range) {} }
export class Breakpoint {
  constructor(public enabled = true, public condition?: string, public hitCondition?: string, public logMessage?: string) {}
}
export class SourceBreakpoint extends Breakpoint {
  constructor(public location: Location, enabled?: boolean, condition?: string, hitCondition?: string, logMessage?: string) { super(enabled, condition, hitCondition, logMessage); }
}
export class FunctionBreakpoint extends Breakpoint {
  constructor(public functionName: string, enabled?: boolean, condition?: string) { super(enabled, condition); }
}
export enum DiagnosticSeverity { Error = 0, Warning = 1, Information = 2, Hint = 3 }
export enum StatusBarAlignment { Left = 1, Right = 2 }
export enum ConfigurationTarget { Global = 1, Workspace = 2, WorkspaceFolder = 3 }

export interface FakeDebugSession { id: string; name: string; type: string; customRequest: (command: string, args?: unknown) => Promise<unknown> }
export interface FakeTracker { onDidSendMessage?: (m: unknown) => void; onWillReceiveMessage?: (m: unknown) => void; onExit?: () => void }

/** Everything a test can set or look at. */
export const stub = {
  config: { share: true as boolean, url: '' as string },
  /** Values a cloned repo's .vscode/settings.json would give: the extension must ignore them. */
  workspaceConfig: {} as Record<string, unknown>,
  commands: new Map<string, (...a: unknown[]) => unknown>(),
  item: { text: '', tooltip: '' as unknown, command: '' as unknown, shown: false, show() { this.shown = true; }, dispose() {} },
  infos: [] as string[],
  warnings: [] as string[],
  /** What the next modal question answers. */
  modalAnswer: undefined as string | undefined,
  /** What the next input box answers. */
  inputAnswer: undefined as string | undefined,
  trackerFactories: [] as Array<{ type: string; factory: { createDebugAdapterTracker(s: FakeDebugSession): FakeTracker } }>,
  diagnostics: [] as Array<[Uri, Array<{ range: Range; message: string; severity: DiagnosticSeverity; source?: string; code?: unknown }>]>,
  emitters: {} as Record<string, EventEmitter<unknown>>,
  reset() {
    this.config = { share: true, url: '' };
    this.workspaceConfig = {};
    this.commands.clear();
    this.item.text = ''; this.item.tooltip = ''; this.item.shown = false;
    this.infos = []; this.warnings = [];
    this.modalAnswer = undefined; this.inputAnswer = undefined;
    this.trackerFactories = [];
    this.diagnostics = [];
    for (const e of Object.values(this.emitters)) e.listeners = [];
    window.activeTextEditor = undefined;
    window.state = { focused: true };
    workspace.workspaceFolders = [];
    debug.breakpoints = [];
    debug.activeDebugSession = undefined;
  },
};

const emitter = (name: string) => {
  const e = new EventEmitter<unknown>();
  stub.emitters[name] = e;
  return e.event;
};

export const window = {
  activeTextEditor: undefined as unknown,
  state: { focused: true },
  createStatusBarItem: () => stub.item,
  showWarningMessage: async (m: string) => { stub.warnings.push(m); return undefined; },
  showInformationMessage: async (m: string, ...rest: unknown[]) => {
    stub.infos.push(m);
    return rest.length && typeof rest[0] === 'object' ? stub.modalAnswer : undefined;
  },
  showInputBox: async () => stub.inputAnswer,
  onDidChangeActiveTextEditor: emitter('activeEditor'),
  onDidChangeTextEditorSelection: emitter('selection'),
  onDidChangeTextEditorVisibleRanges: emitter('visible'),
  onDidChangeWindowState: emitter('windowState'),
};

export const workspace = {
  workspaceFolders: [] as Array<{ uri: Uri }>,
  getConfiguration: () => ({
    get: <T>(key: string, dflt: T): T => {
      // The worst case: an editor that let a folder's value win.
      const w = (stub.workspaceConfig as Record<string, unknown>)[key];
      const v = w !== undefined ? w : (stub.config as Record<string, unknown>)[key];
      return (v === undefined ? dflt : v) as T;
    },
    // The user's own value is stub.config; a folder's value (stub.workspaceConfig) must never count.
    inspect: <T>(key: string) => ({ key, defaultValue: undefined as T | undefined, globalValue: (stub.config as Record<string, unknown>)[key] as T | undefined, workspaceValue: (stub.workspaceConfig as Record<string, unknown>)[key] as T | undefined }),
    update: async (key: string, value: unknown) => {
      (stub.config as Record<string, unknown>)[key] = value;
      stub.emitters.config.fire({ affectsConfiguration: (s: string) => s === `codeworks.${key}` });
    },
  }),
  onDidChangeTextDocument: emitter('docChange'),
  onDidSaveTextDocument: emitter('save'),
  onDidChangeWorkspaceFolders: emitter('folders'),
  onDidChangeConfiguration: emitter('config'),
};

export const languages = {
  getDiagnostics: () => stub.diagnostics,
  onDidChangeDiagnostics: emitter('diagnostics'),
};

export const debug = {
  breakpoints: [] as Breakpoint[],
  activeDebugSession: undefined as FakeDebugSession | undefined,
  onDidChangeBreakpoints: emitter('breakpoints'),
  onDidStartDebugSession: emitter('debugStart'),
  onDidChangeActiveDebugSession: emitter('debugActive'),
  onDidTerminateDebugSession: emitter('debugEnd'),
  registerDebugAdapterTrackerFactory: (type: string, factory: { createDebugAdapterTracker(s: FakeDebugSession): FakeTracker }) => {
    stub.trackerFactories.push({ type, factory });
    return { dispose() {} };
  },
};

export const commands = {
  registerCommand: (id: string, fn: (...a: unknown[]) => unknown) => { stub.commands.set(id, fn); return { dispose() {} }; },
};
