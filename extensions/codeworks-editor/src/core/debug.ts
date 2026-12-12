// Reading a debugger stop, read-only (contract section 2.2). The only requests this extension ever sends a debug adapter
// are the three below, the ones the debugger's own Call Stack and Variables views send. Every request goes through
// `readOnlyRequest`, which refuses anything else, so nothing here can run, step, change or evaluate anything.
import { CAPS } from './caps';
import type { LocalItem, StackItem, StoppedInfo } from './report';

export const READ_ONLY_REQUESTS = Object.freeze(['stackTrace', 'scopes', 'variables'] as const);
export type ReadOnlyRequest = (typeof READ_ONLY_REQUESTS)[number];

/** Sends one request to the debug adapter (the wiring passes `session.customRequest`). */
export type SendRequest = (command: string, args: Record<string, unknown>) => PromiseLike<unknown>;

export class NotReadOnlyError extends Error {
  constructor(command: string) {
    super(`refused debug request "${command}": only ${READ_ONLY_REQUESTS.join(', ')} may be sent`);
  }
}

export function isReadOnlyRequest(command: unknown): command is ReadOnlyRequest {
  return typeof command === 'string' && (READ_ONLY_REQUESTS as readonly string[]).includes(command);
}

/** The one gate every debug request goes through: anything but the read-only three throws before reaching the adapter. */
export function readOnlyRequest(send: SendRequest, command: string, args: Record<string, unknown>): Promise<unknown> {
  if (!isReadOnlyRequest(command)) return Promise.reject(new NotReadOnlyError(command));
  return Promise.resolve(send(command, args));
}

/**
 * The requests the editor itself (the user's Continue, Step, Restart buttons) sends the debug adapter that make a stopped
 * program move on. The tracker only watches for them (onWillReceiveMessage) to forget the stop it showed: it never sends
 * one, and readOnlyRequest refuses every one of them.
 */
export const RESUMING_REQUESTS = Object.freeze(['continue', 'next', 'stepIn', 'stepOut', 'stepBack', 'reverseContinue', 'goto', 'restartFrame', 'restart'] as const);

/** True when a message the editor is sending the debug adapter makes the program move on, so the stop shown is over. */
export function clearsStop(message: unknown): boolean {
  if (!message || typeof message !== 'object') return false;
  const m = message as { type?: unknown; command?: unknown };
  return m.type === 'request' && typeof m.command === 'string' && (RESUMING_REQUESTS as readonly string[]).includes(m.command);
}

/** A debug adapter event the tracker cares about, or null. */
export type TrackedEvent =
  | { kind: 'stopped'; reason: string; text?: string; threadId?: number }
  | { kind: 'continued' }
  | { kind: 'terminated' };

/** Reads a message the debug adapter sent; only `stopped`, `continued`, `terminated` and `exited` events count. */
export function readTrackerMessage(message: unknown): TrackedEvent | null {
  if (!message || typeof message !== 'object') return null;
  const m = message as { type?: unknown; event?: unknown; body?: unknown };
  if (m.type !== 'event') return null;
  const body = (m.body && typeof m.body === 'object' ? m.body : {}) as Record<string, unknown>;
  if (m.event === 'stopped') {
    const text = typeof body.text === 'string' && body.text ? body.text : typeof body.description === 'string' && body.description ? body.description : undefined;
    return {
      kind: 'stopped',
      reason: typeof body.reason === 'string' ? body.reason : 'stopped',
      ...(text ? { text } : {}),
      ...(typeof body.threadId === 'number' ? { threadId: body.threadId } : {}),
    };
  }
  if (m.event === 'continued') return { kind: 'continued' };
  if (m.event === 'terminated' || m.event === 'exited') return { kind: 'terminated' };
  return null;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * A source path as the adapter gives it. In a real code-server the node debugger reports `vscode-remote://<host>/<path>`
 * (the editor's address of the file, found by the real-code-server test), in a desktop editor a plain path; both mean the
 * same file on this machine. A `file://` address is read the same way; any other form (such as `node:internal/...`) is kept.
 */
export function adapterPath(p: string): string {
  const m = /^(?:vscode-remote|file):\/\/[^/]*(\/.*)$/i.exec(p);
  if (!m) return p;
  try { return decodeURIComponent(m[1]); } catch { return m[1]; }
}

/**
 * What a stop looks like: the stopped thread's stack (at most 20 frames), and the top frame's first non-expensive scope's
 * variables (at most 30, one level). Sends only stackTrace, scopes and variables, through `readOnlyRequest`. A failing
 * request leaves its part empty.
 */
export async function readStop(send: SendRequest, ev: { reason: string; text?: string; threadId?: number }): Promise<StoppedInfo> {
  const info: StoppedInfo = { reason: ev.reason, ...(ev.text ? { text: ev.text } : {}), thread: ev.threadId ?? 0, stack: [], locals: [] };
  if (ev.threadId === undefined) return info;
  let frames: unknown[];
  try {
    const st = obj(await readOnlyRequest(send, 'stackTrace', { threadId: ev.threadId, startFrame: 0, levels: CAPS.stack }));
    frames = arr(st.stackFrames).slice(0, CAPS.stack);
  } catch { return info; }
  info.stack = frames.map((f): StackItem => {
    const fr = obj(f);
    const p = adapterPath(str(obj(fr.source).path));
    return { name: str(fr.name) || '(unknown)', ...(p ? { path: p } : {}), line: num(fr.line) };
  });
  const top = obj(frames[0]);
  const topPath = adapterPath(str(obj(top.source).path));
  if (topPath) info.at = { path: topPath, line: num(top.line), col: num(top.column) };
  if (typeof top.id !== 'number') return info;
  let scope: Record<string, unknown> | undefined;
  try {
    const sc = obj(await readOnlyRequest(send, 'scopes', { frameId: top.id }));
    scope = arr(sc.scopes).map(obj).find((s) => s.expensive !== true && typeof s.variablesReference === 'number' && s.variablesReference > 0);
  } catch { return info; }
  if (!scope) return info;
  try {
    const vs = obj(await readOnlyRequest(send, 'variables', { variablesReference: scope.variablesReference, start: 0, count: CAPS.locals }));
    info.locals = arr(vs.variables).slice(0, CAPS.locals).map((v): LocalItem => {
      const o = obj(v);
      const t = str(o.type);
      return { name: str(o.name), value: str(o.value), ...(t ? { type: t } : {}) };
    });
  } catch { /* no locals */ }
  return info;
}
