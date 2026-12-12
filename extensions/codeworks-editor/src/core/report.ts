// The report this editor sends CodeWorks (contract section 3), built from plain data the wiring gathers. Every cap,
// the errors-first order, the workspace-only diagnostics and the secret-path rule live here.
import path from 'node:path';
import { CAPS, clip, cutText } from './caps';
import { isInside, isSecretPath, type SecretPathOptions } from './secretPath';

export interface Pos { line: number; col: number }

export interface EditorReport {
  v: 1;
  window: string;
  /** Counts this window's reports (1, 2, ...), so CodeWorks can drop one that arrives after a newer one. */
  seq: number;
  /** When something last really changed in this window (milliseconds since 1970): not the heartbeat. */
  changedAt: number;
  folders: string[];
  focused: boolean;
  closed?: true;
  /** false: sharing is off; the report only says which folders the window has (for "Ask Claude about this"). */
  shared?: false;
  file?: { path: string; language: string; dirty: boolean; lines: number; visible: { from: number; to: number } };
  /** `hidden`: something is selected, but its text may not be sent (an unsaved document or a secret file). */
  selection?: { path: string; from: Pos; to: Pos; text: string; cut: boolean; hidden?: true };
  diagnostics: { errors: number; warnings: number; items: DiagnosticItem[] };
  breakpoints: BreakpointItem[];
  debug?: { name: string; type: string; stopped?: StoppedInfo };
}

export interface DiagnosticItem { path: string; line: number; col: number; severity: 'error' | 'warning'; message: string; source?: string; code?: string }
export interface BreakpointItem { path?: string; line?: number; fn?: string; enabled: boolean; condition?: string; hit?: string; log?: string }
export interface StackItem { name: string; path?: string; line: number }
export interface LocalItem { name: string; value: string; type?: string }
export interface StoppedInfo { reason: string; text?: string; thread: number; at?: { path: string; line: number; col: number }; stack: StackItem[]; locals: LocalItem[] }

/** What the wiring hands over: the editor's state as plain data (lines and columns already 1-based). */
export interface EditorSnapshot {
  window: string;
  seq: number;
  changedAt: number;
  folders: string[];
  focused: boolean;
  /** The active editor's document; `path` null for an untitled or other non-file document. */
  file?: { path: string | null; language: string; dirty: boolean; lines: number; visible: { from: number; to: number } };
  /** The first selection of the active editor, with its text (empty selections are left out by the wiring or here). */
  selection?: { path: string | null; from: Pos; to: Pos; text: string };
  diagnostics: Array<{ path: string | null; line: number; col: number; severity: 'error' | 'warning'; message: string; source?: string; code?: string }>;
  breakpoints: Array<{ path?: string | null; line?: number; fn?: string; enabled: boolean; condition?: string; hit?: string; log?: string }>;
  debug?: { name: string; type: string; stopped?: StoppedInfo };
}

/** What a non-file document reports as its path. */
export const UNTITLED = 'untitled';

/**
 * A selection's start and end as the report gives them (1-based). A selection of whole lines ends at column 1 of the
 * line after the last one; it is reported as ending at the end of its last line instead. `lineLength` gives a line's
 * length (0-based line number).
 */
export function selectionRange(start: { line: number; character: number }, end: { line: number; character: number }, lineLength: (line: number) => number): { from: Pos; to: Pos } {
  let e = end;
  if (end.character === 0 && end.line > start.line) e = { line: end.line - 1, character: Math.max(0, lineLength(end.line - 1)) };
  return { from: { line: start.line + 1, col: start.character + 1 }, to: { line: e.line + 1, col: e.character + 1 } };
}

const posOk = (n: number) => (Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1);
const pathOf = (p: string | null | undefined): string => (p ? clip(p, CAPS.path) : UNTITLED);

/** True when a diagnostic's file is inside one of the workspace folders. */
export function inWorkspace(p: string | null, folders: string[]): boolean {
  if (!p || !path.isAbsolute(p)) return false;
  const n = path.normalize(p);
  return folders.some((f) => isInside(n, path.normalize(f)));
}

/** The workspace's diagnostics: only its own files, errors first, then by file and line, at most 100, messages cut. */
export function buildDiagnostics(items: EditorSnapshot['diagnostics'], folders: string[]): EditorReport['diagnostics'] {
  const mine = items.filter((d) => inWorkspace(d.path, folders));
  const errors = mine.filter((d) => d.severity === 'error').length;
  const warnings = mine.filter((d) => d.severity === 'warning').length;
  const rank = (d: { severity: string }) => (d.severity === 'error' ? 0 : 1);
  const sorted = [...mine].sort((a, b) => rank(a) - rank(b) || (a.path! < b.path! ? -1 : a.path! > b.path! ? 1 : 0) || a.line - b.line || a.col - b.col);
  return {
    errors,
    warnings,
    items: sorted.slice(0, CAPS.diagnostics).map((d) => ({
      path: pathOf(d.path),
      line: posOk(d.line),
      col: posOk(d.col),
      severity: d.severity,
      message: clip(d.message, CAPS.diagnosticMessage),
      ...(d.source ? { source: clip(d.source, CAPS.diagnosticSourceCode) } : {}),
      ...(d.code ? { code: clip(d.code, CAPS.diagnosticSourceCode) } : {}),
    })),
  };
}

export function buildBreakpoints(items: EditorSnapshot['breakpoints']): BreakpointItem[] {
  return items.slice(0, CAPS.breakpoints).map((b) => {
    const out: BreakpointItem = { enabled: !!b.enabled };
    if (b.fn !== undefined) out.fn = clip(b.fn, CAPS.name);
    else {
      out.path = pathOf(b.path);
      if (b.line !== undefined) out.line = posOk(b.line);
    }
    if (b.condition) out.condition = clip(b.condition, CAPS.breakpointText);
    if (b.hit) out.hit = clip(b.hit, CAPS.breakpointText);
    if (b.log) out.log = clip(b.log, CAPS.breakpointText);
    return out;
  });
}

/** Text shown in place of a variable value that may not leave the editor. */
export const HIDDEN_VALUE = '[hidden: secret file]';

/** Caps a debugger stop, and hides the variable values when the stop is in a secret file. */
export function capStopped(s: StoppedInfo, secret: SecretPathOptions): StoppedInfo {
  const atSecret = !!s.at && isSecretPath(s.at.path, secret);
  const out: StoppedInfo = {
    reason: clip(s.reason || 'stopped', CAPS.name),
    thread: Number.isFinite(s.thread) ? Math.floor(s.thread) : 0,
    stack: s.stack.slice(0, CAPS.stack).map((f) => ({
      name: clip(f.name, CAPS.name),
      ...(f.path ? { path: clip(f.path, CAPS.path) } : {}),
      line: posOk(f.line),
    })),
    locals: s.locals.slice(0, CAPS.locals).map((l) => ({
      name: clip(l.name, CAPS.name),
      value: atSecret ? HIDDEN_VALUE : clip(l.value, CAPS.value),
      ...(l.type ? { type: clip(l.type, CAPS.name) } : {}),
    })),
  };
  if (s.text) out.text = clip(s.text, CAPS.stopText);
  if (s.at) out.at = { path: clip(s.at.path, CAPS.path), line: posOk(s.at.line), col: posOk(s.at.col) };
  return out;
}

/** Builds the report from a snapshot. Nothing in it exceeds the contract's caps. */
export function buildReport(snap: EditorSnapshot, secret: SecretPathOptions): EditorReport {
  const folders = snap.folders.slice(0, CAPS.folders).map((f) => clip(f, CAPS.path));
  const report: EditorReport = {
    v: 1,
    window: snap.window,
    seq: snap.seq,
    changedAt: snap.changedAt,
    folders,
    focused: !!snap.focused,
    diagnostics: buildDiagnostics(snap.diagnostics, folders),
    breakpoints: buildBreakpoints(snap.breakpoints),
  };
  if (snap.file) {
    const from = posOk(snap.file.visible.from);
    report.file = {
      path: pathOf(snap.file.path),
      language: clip(snap.file.language, CAPS.name),
      dirty: !!snap.file.dirty,
      lines: Math.max(0, Math.floor(snap.file.lines) || 0),
      visible: { from, to: Math.max(from, posOk(snap.file.visible.to)) },
    };
  }
  const sel = snap.selection;
  const empty = !sel || (sel.from.line === sel.to.line && sel.from.col === sel.to.col);
  if (sel && !empty) {
    // A non-file document sends no text; neither does a secret file.
    const hide = !sel.path || isSecretPath(sel.path, secret);
    const t = hide ? { text: '', cut: false } : cutText(sel.text, CAPS.selectionText);
    report.selection = { path: pathOf(sel.path), from: { line: posOk(sel.from.line), col: posOk(sel.from.col) }, to: { line: posOk(sel.to.line), col: posOk(sel.to.col) }, text: t.text, cut: t.cut, ...(hide ? { hidden: true as const } : {}) };
  }
  if (snap.debug) {
    report.debug = { name: clip(snap.debug.name, CAPS.name), type: clip(snap.debug.type, CAPS.name) };
    if (snap.debug.stopped) report.debug.stopped = capStopped(snap.debug.stopped, secret);
  }
  return report;
}

/** The report that tells CodeWorks the window is going away (or sharing was turned off). */
export function closedReport(window: string, seq: number, changedAt: number, folders: string[]): EditorReport {
  return { v: 1, window, seq, changedAt, folders: folders.slice(0, CAPS.folders).map((f) => clip(f, CAPS.path)), focused: false, closed: true, diagnostics: { errors: 0, warnings: 0, items: [] }, breakpoints: [] };
}

/**
 * The report a window sends while sharing is off, right before "Ask Claude about this": only which folders it has, so
 * CodeWorks knows which project the question is for. Nothing of the editor's state is in it, and Claude is shown nothing.
 */
export function privateReport(window: string, seq: number, changedAt: number, folders: string[], focused: boolean): EditorReport {
  return { v: 1, window, seq, changedAt, folders: folders.slice(0, CAPS.folders).map((f) => clip(f, CAPS.path)), focused: !!focused, shared: false, diagnostics: { errors: 0, warnings: 0, items: [] }, breakpoints: [] };
}

export interface AskBody {
  v: 1;
  window: string;
  folders: string[];
  question: string;
  selection: { path: string; from: Pos; to: Pos; text: string; cut: boolean };
}

export type AskResult = { ok: true; body: AskBody } | { ok: false; reason: string };

/** Why code in this document may not be sent to Claude, or null when it may. */
export function askRefusal(p: string | null, secret: SecretPathOptions): string | null {
  if (!p) return 'Save the file first: only code in a saved file can be sent to Claude.';
  if (isSecretPath(p, secret)) return 'This file looks like it holds keys or passwords, so its text is not sent to Claude.';
  return null;
}

/** The body of an "Ask Claude about this" request; refused for a non-file document or a secret file. */
export function buildAsk(
  window: string,
  folders: string[],
  question: string,
  sel: { path: string | null; from: Pos; to: Pos; text: string },
  secret: SecretPathOptions,
): AskResult {
  const refusal = askRefusal(sel.path, secret);
  if (refusal || !sel.path) return { ok: false, reason: refusal ?? 'Select some code first.' };
  if (!sel.text) return { ok: false, reason: 'Select some code first.' };
  const t = cutText(sel.text, CAPS.askSelectionText);
  return {
    ok: true,
    body: {
      v: 1,
      window,
      folders: folders.slice(0, CAPS.folders),
      question: clip(question.trim(), CAPS.question),
      selection: { path: clip(sel.path, CAPS.path), from: { line: posOk(sel.from.line), col: posOk(sel.from.col) }, to: { line: posOk(sel.to.line), col: posOk(sel.to.col) }, text: t.text, cut: t.cut },
    },
  };
}
