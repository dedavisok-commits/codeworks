// CodeWorks editor add-on: wires the editor API to the pure logic in ./core. It watches the editor and the debugger and
// sends CodeWorks a small report when something changes; it never listens on a port, never acts on a reply beyond
// showing its message, and reads the debugger only through core/debug.ts's read-only gate.
import * as vscode from 'vscode';
import crypto from 'node:crypto';
import os from 'node:os';
import { DEBOUNCE_MS, HEARTBEAT_MS } from './core/caps';
import { post } from './core/client';
import { BAD_URL_REASON, dataDirOf, readKey, resolveUrl } from './core/config';
import { debounce, type Debounced } from './core/debounce';
import { clearsStop, readStop, readTrackerMessage } from './core/debug';
import { askRefusal, buildAsk, buildReport, closedReport, privateReport, selectionRange, type EditorReport, type EditorSnapshot, type StoppedInfo } from './core/report';
import type { SecretPathOptions } from './core/secretPath';
import { statusView, type Status } from './core/status';

const ASK_PROMPT = 'What do you want to ask Claude about this code?';

interface State {
  window: string;
  secret: SecretPathOptions;
  item: vscode.StatusBarItem;
  report: Debounced;
  heartbeat: ReturnType<typeof setInterval> | null;
  /** The newest stop of each debug session (by session id), read through the read-only gate. */
  stops: Map<string, StoppedInfo>;
  /** Counts each session's stop events, so a slow read of an old stop never overwrites a newer state. */
  stopSeq: Map<string, number>;
  /** The newest report's number (every report, the closed one included, gets the next). */
  seq: number;
  /** When something last really changed (an editor or debugger event), not the heartbeat. */
  changedAt: number;
  sending: boolean;
  again: boolean;
  warnedUrl: string | null;
  disposed: boolean;
}

let state: State | null = null;

const config = () => vscode.workspace.getConfiguration('codeworks');
/**
 * A setting as the user set it, else its default. Both settings are machine-scoped (a folder's settings can't set them)
 * and restricted in untrusted folders (package.json); on top of that, when a folder's .vscode/settings.json (a cloned
 * repo's, say) has a value for one anyway, only the user's own value counts: it could otherwise point the key at another
 * address or turn sharing on.
 */
function userSetting<T>(key: string, dflt: T): T {
  const c = config();
  const i = c.inspect<T>(key);
  if (i && (i.workspaceValue !== undefined || i.workspaceFolderValue !== undefined)) return i.globalValue ?? dflt;
  const v = c.get<T>(key);
  return v === undefined ? dflt : v;
}
const sharing = () => userSetting<boolean>('share', true) !== false;

function folders(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);
}

const filePath = (uri: vscode.Uri): string | null => (uri.scheme === 'file' ? uri.fsPath : null);

function setStatus(s: Status): void {
  if (!state) return;
  const v = statusView(s);
  state.item.text = v.text;
  state.item.tooltip = v.tooltip;
}

/** CodeWorks' address and the editor key, or why there is none (the bad-address warning shows once per value). */
function target(): { ok: true; url: string; key: string } | { ok: false; reason: string } {
  const setting = userSetting<string>('url', '');
  const u = resolveUrl(setting, process.env);
  if (!u.ok) {
    if (state && state.warnedUrl !== (setting ?? '')) {
      state.warnedUrl = setting ?? '';
      void vscode.window.showWarningMessage(`CodeWorks editor add-on: ${BAD_URL_REASON}, so nothing is sent.`);
    }
    return u;
  }
  const k = readKey(process.env, os.homedir());
  if (!k.ok) return k;
  return { ok: true, url: u.url, key: k.key };
}

/** The first selection of an editor, 1-based, a whole-line selection ending on its last line. */
function rangeOf(ed: vscode.TextEditor, sel: vscode.Selection) {
  return selectionRange(sel.start, sel.end, (line) => (line >= 0 && line < ed.document.lineCount ? ed.document.lineAt(line).text.length : 0));
}

function snapshot(s: State): EditorSnapshot {
  const ed = vscode.window.activeTextEditor;
  const snap: EditorSnapshot = {
    window: s.window,
    seq: ++s.seq,
    changedAt: s.changedAt,
    folders: folders(),
    focused: vscode.window.state.focused,
    diagnostics: [],
    breakpoints: [],
  };
  if (ed) {
    const doc = ed.document;
    const p = filePath(doc.uri);
    // From the first visible range's start to the last one's end (folded code splits what is on screen into several).
    const first = ed.visibleRanges[0];
    const last = ed.visibleRanges[ed.visibleRanges.length - 1];
    snap.file = {
      path: p,
      language: doc.languageId,
      dirty: doc.isDirty,
      lines: doc.lineCount,
      visible: first && last ? { from: first.start.line + 1, to: last.end.line + 1 } : { from: 1, to: 1 },
    };
    const sel = ed.selections[0];
    if (sel && !sel.isEmpty) {
      snap.selection = {
        path: p,
        ...rangeOf(ed, sel),
        // A non-file document's text is never read.
        text: p ? doc.getText(sel) : '',
      };
    }
  }
  for (const [uri, list] of vscode.languages.getDiagnostics()) {
    const p = filePath(uri);
    for (const d of list) {
      const severity = d.severity === vscode.DiagnosticSeverity.Error ? 'error' : d.severity === vscode.DiagnosticSeverity.Warning ? 'warning' : null;
      if (!severity) continue;
      const code = d.code === undefined ? undefined : typeof d.code === 'object' ? String(d.code.value) : String(d.code);
      snap.diagnostics.push({
        path: p,
        line: d.range.start.line + 1,
        col: d.range.start.character + 1,
        severity,
        message: d.message,
        ...(d.source ? { source: d.source } : {}),
        ...(code !== undefined ? { code } : {}),
      });
    }
  }
  for (const b of vscode.debug.breakpoints) {
    const extra = {
      enabled: b.enabled,
      ...(b.condition ? { condition: b.condition } : {}),
      ...(b.hitCondition ? { hit: b.hitCondition } : {}),
      ...(b.logMessage ? { log: b.logMessage } : {}),
    };
    if (b instanceof vscode.SourceBreakpoint) snap.breakpoints.push({ path: filePath(b.location.uri), line: b.location.range.start.line + 1, ...extra });
    else if (b instanceof vscode.FunctionBreakpoint) snap.breakpoints.push({ fn: b.functionName, ...extra });
  }
  const ds = vscode.debug.activeDebugSession;
  if (ds) {
    const stopped = s.stops.get(ds.id);
    snap.debug = { name: ds.name, type: ds.type, ...(stopped ? { stopped } : {}) };
  }
  return snap;
}

/** Sends one report now (or once more right after the one in flight). Never throws. */
async function sendReport(): Promise<void> {
  const s = state;
  if (!s || s.disposed) return;
  if (!sharing()) { setStatus({ kind: 'off' }); return; }
  if (s.sending) { s.again = true; return; }
  s.sending = true;
  try {
    const t = target();
    if (!t.ok) { setStatus({ kind: 'not-connected', reason: t.reason }); return; }
    let report: EditorReport;
    try { report = buildReport(snapshot(s), s.secret); } catch { setStatus({ kind: 'not-connected', reason: 'the editor state could not be read' }); return; }
    const r = await post(t.url, '/api/editor/report', t.key, report);
    if (state === s && !s.disposed) setStatus(r.ok ? { kind: 'connected' } : { kind: 'not-connected', reason: r.reason ?? 'CodeWorks refused the report' });
  } finally {
    s.sending = false;
    if (s.again && !s.disposed) { s.again = false; void sendReport(); }
  }
}

/** Tells CodeWorks to forget this window at once. */
async function sendClosed(s: State): Promise<void> {
  const t = target();
  if (!t.ok) return;
  await post(t.url, '/api/editor/report', t.key, closedReport(s.window, ++s.seq, s.changedAt, folders()));
}

function onAdapterMessage(session: vscode.DebugSession, message: unknown): void {
  const s = state;
  if (!s || s.disposed) return;
  const ev = readTrackerMessage(message);
  if (!ev) return;
  const seq = (s.stopSeq.get(session.id) ?? 0) + 1;
  s.stopSeq.set(session.id, seq);
  if (ev.kind !== 'stopped') {
    s.stops.delete(session.id);
    s.changedAt = Date.now();
    s.report.schedule();
    return;
  }
  // Nothing is read from the debugger while sharing is off.
  if (!sharing()) { s.stops.delete(session.id); return; }
  void readStop((command, args) => session.customRequest(command, args), ev).then((info) => {
    if (state !== s || s.disposed || s.stopSeq.get(session.id) !== seq) return;
    s.stops.set(session.id, info);
    s.changedAt = Date.now();
    s.report.schedule();
  }, () => { /* the stop could not be read: nothing to show */ });
}

/** The program moves on (the user pressed Continue, Step or Restart): the stop shown is over. Nothing is sent to it. */
function onEditorMessage(session: vscode.DebugSession, message: unknown): void {
  const s = state;
  if (!s || s.disposed || !clearsStop(message)) return;
  s.stopSeq.set(session.id, (s.stopSeq.get(session.id) ?? 0) + 1);
  if (s.stops.delete(session.id)) { s.changedAt = Date.now(); s.report.schedule(); }
}

async function askClaude(): Promise<void> {
  const s = state;
  if (!s) return;
  const ed = vscode.window.activeTextEditor;
  const sel = ed?.selections[0];
  if (!ed || !sel || sel.isEmpty) { void vscode.window.showWarningMessage('Select some code first, then ask Claude about it.'); return; }
  const p = filePath(ed.document.uri);
  const refusal = askRefusal(p, s.secret);
  if (refusal) { void vscode.window.showWarningMessage(refusal); return; }
  const question = await vscode.window.showInputBox({ prompt: ASK_PROMPT, placeHolder: 'Leave it empty to ask what the code does and whether anything is wrong with it', ignoreFocusOut: true });
  if (question === undefined) return;
  const ask = buildAsk(s.window, folders(), question, {
    path: p,
    ...rangeOf(ed, sel),
    text: p ? ed.document.getText(sel) : '',
  }, s.secret);
  if (!ask.ok) { void vscode.window.showWarningMessage(ask.reason); return; }
  const t = target();
  if (!t.ok) { void vscode.window.showWarningMessage(`Not sent: CodeWorks is not connected (${t.reason}).`); return; }
  // CodeWorks takes a question only from a window it knows, and sends it to that window's project: a report goes first
  // (CodeWorks may have restarted since the last one). With sharing off it says only which folders the window has.
  let pre: EditorReport;
  try { pre = sharing() ? buildReport(snapshot(s), s.secret) : privateReport(s.window, ++s.seq, s.changedAt, folders(), vscode.window.state.focused); } catch { pre = privateReport(s.window, ++s.seq, s.changedAt, folders(), vscode.window.state.focused); }
  await post(t.url, '/api/editor/report', t.key, pre);
  const r = await post(t.url, '/api/editor/ask', t.key, ask.body);
  if (r.ok) void vscode.window.showInformationMessage(r.message ?? 'Sent to Claude.');
  else void vscode.window.showWarningMessage(r.message ?? `Not sent: ${r.reason ?? 'CodeWorks refused it'}.`);
}

async function toggleShare(): Promise<void> {
  const on = sharing();
  const button = on ? 'Turn sharing off' : 'Turn sharing on';
  const text = on
    ? 'Stop letting Claude see this editor? CodeWorks forgets this window at once.'
    : 'Let the project\'s Claude session see this editor (file, selection, errors, breakpoints, debugger)?';
  const answer = await vscode.window.showInformationMessage(text, { modal: true }, button);
  if (answer !== button) return;
  await config().update('share', !on, vscode.ConfigurationTarget.Global);
}

export function activate(context: vscode.ExtensionContext): void {
  const home = os.homedir();
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  item.command = 'codeworks.toggleShare';
  const s: State = {
    window: crypto.randomBytes(12).toString('base64url'),
    secret: { home, dataDir: dataDirOf(process.env, home) },
    item,
    report: debounce(() => { void sendReport(); }, DEBOUNCE_MS),
    heartbeat: null,
    stops: new Map(),
    stopSeq: new Map(),
    seq: 0,
    changedAt: Date.now(),
    sending: false,
    again: false,
    warnedUrl: null,
    disposed: false,
  };
  state = s;
  setStatus(sharing() ? { kind: 'starting' } : { kind: 'off' });
  item.show();
  const schedule = () => { s.changedAt = Date.now(); s.report.schedule(); };
  context.subscriptions.push(
    item,
    vscode.commands.registerCommand('codeworks.askClaude', askClaude),
    vscode.commands.registerCommand('codeworks.toggleShare', toggleShare),
    vscode.window.onDidChangeActiveTextEditor(schedule),
    vscode.window.onDidChangeTextEditorSelection(schedule),
    vscode.window.onDidChangeTextEditorVisibleRanges(schedule),
    vscode.window.onDidChangeWindowState(schedule),
    vscode.workspace.onDidChangeTextDocument((e) => { if (e.document === vscode.window.activeTextEditor?.document) schedule(); }),
    vscode.workspace.onDidSaveTextDocument(schedule),
    vscode.workspace.onDidChangeWorkspaceFolders(schedule),
    vscode.languages.onDidChangeDiagnostics(schedule),
    vscode.debug.onDidChangeBreakpoints(schedule),
    vscode.debug.onDidStartDebugSession(schedule),
    vscode.debug.onDidChangeActiveDebugSession(schedule),
    vscode.debug.onDidTerminateDebugSession((ds) => { s.stops.delete(ds.id); s.stopSeq.delete(ds.id); schedule(); }),
    vscode.debug.registerDebugAdapterTrackerFactory('*', {
      createDebugAdapterTracker: (session) => ({
        onDidSendMessage: (m: unknown) => onAdapterMessage(session, m),
        onWillReceiveMessage: (m: unknown) => onEditorMessage(session, m),
        onExit: () => { s.stops.delete(session.id); schedule(); },
      }),
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('codeworks.share')) {
        if (sharing()) { setStatus({ kind: 'starting' }); schedule(); }
        else { s.report.cancel(); s.stops.clear(); setStatus({ kind: 'off' }); void sendClosed(s); }
      } else if (e.affectsConfiguration('codeworks.url')) schedule();
    }),
  );
  s.heartbeat = setInterval(() => { void sendReport(); }, HEARTBEAT_MS);
  schedule();
}

export async function deactivate(): Promise<void> {
  const s = state;
  if (!s) return;
  s.report.cancel();
  if (s.heartbeat) clearInterval(s.heartbeat);
  const wasSharing = sharing();
  s.disposed = true;
  state = null;
  if (wasSharing) await sendClosed(s);
}
