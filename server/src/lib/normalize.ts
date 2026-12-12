import os from 'node:os';
import path from 'node:path';
import type { NewCwEvent } from './events.js';
import { ownCopyAt } from '../features/own-copies/record.js';
import {
  PASSIVE_HOOK_KINDS, configChangeSummary, elicitationPayload, elicitationSummary, fileChangedSummary, instructionsSummary,
  permissionDeniedPayload, permissionDeniedSummary,
} from './hearEvents.js';

/** Raw Claude Code hook payload (shape captured in docs/samples/hooks/). */
export type HookPayload = Record<string, unknown> & {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  agent_id?: string;
  agent_type?: string;
};

const KIND: Record<string, string> = {
  SessionStart: 'session_start',
  SessionEnd: 'session_end',
  UserPromptSubmit: 'prompt',
  PreToolUse: 'pre_tool_use',
  PostToolUse: 'post_tool_use',
  PostToolUseFailure: 'tool_failure',
  PermissionRequest: 'permission_request',
  Notification: 'notification',
  Stop: 'stop',
  StopFailure: 'stop_failure',
  SubagentStart: 'subagent_start',
  SubagentStop: 'subagent_stop',
  TaskCreated: 'task_created',
  TaskCompleted: 'task_completed',
  PreCompact: 'pre_compact',
  PostCompact: 'post_compact',
  CwdChanged: 'cwd_changed',
  // Services/hookInstaller.ts OPTIONAL_EVENTS: installed only when this Claude Code knows them.
  Elicitation: 'elicitation',
  PermissionDenied: 'permission_denied',
  InstructionsLoaded: 'instructions_loaded',
  ConfigChange: 'config_change',
  FileChanged: 'file_changed',
  // Sent by the session guard (server/src/guard/session-guard.mjs) when it refuses a command, not by Claude Code.
  GuardRefused: 'guard_refused',
};

/**
 * Every kind of event Claude Code's hooks send, passive ones included (lib/hearEvents.ts PASSIVE_HOOK_KINDS).
 * Whether an event came from a hook is this set; whether it shows Claude is running is HOOK_KINDS below.
 */
export const ALL_HOOK_KINDS: ReadonlySet<string> = new Set(Object.values(KIND));
/** The kinds of event Claude Code's hooks send that mean Claude itself is running (a session's first one ends the trust question). */
export const HOOK_KINDS: ReadonlySet<string> = new Set(Object.values(KIND).filter((k) => !PASSIVE_HOOK_KINDS.has(k)));

/**
 * Folders directly in a project root that are never projects: dependency folders and lost+found (hidden folders aren't
 * either). services/sessions.ts projectFolderOf and projectOf below share it, so a folder's label and its project agree.
 */
export const NOT_PROJECT_NAMES: ReadonlySet<string> = new Set(['node_modules', 'vendor', 'lost+found']);
/** A folder directly in a project root can be a project: not hidden, not a dependency folder. */
export const mayBeProject = (name: string) => !!name && !name.startsWith('.') && !NOT_PROJECT_NAMES.has(name);

export const MAX_PAYLOAD_BYTES = 64 * 1024;

/**
 * The roots whose children are projects, plus (apps) the app folders of the Android apps folder, which are projects of
 * their own although their parent is not a root (services/projects.ts scanRootsOf).
 */
export type ProjectRoots = string[] & { apps?: ReadonlyArray<{ name: string; path: string; root: string }> };

/**
 * Map a cwd to the project name: an Android app in roots.apps that holds it, else the first path segment below a
 * configured root (the deepest root that holds it). A folder of the Android apps folder that isn't an app (docs/,
 * scripts/) stays part of the Android apps folder's project.
 * Any other folder (outside every root, a root itself such as ~/projects, or a hidden or dependency folder of a root
 * such as ~/projects/.scratch, which no project holds) is named by its path, so it never shares a name with a project and
 * is never '': the home folder is "~", a folder inside it "~/<path>", anything else its full path ("/" stays "/").
 */
export function projectOf(cwd: string, roots: ProjectRoots, home = os.homedir()): string {
  if (!cwd) return '';
  // An own copy (features/own-copies) sits outside every project root, in CodeWorks' own folder: it is its project's.
  // Looked up once: the project's own folder is named the plain way.
  const copy = ownCopyAt(path.resolve(cwd));
  return plainProjectOf(copy ? copy.project : cwd, roots, home);
}

function plainProjectOf(cwd: string, roots: ProjectRoots, home: string): string {
  const norm = path.resolve(cwd);
  for (const a of roots.apps ?? []) {
    const p = path.resolve(a.path);
    if (norm === p || norm.startsWith(p + path.sep)) return a.name;
  }
  for (const root of roots.map((r) => path.resolve(r)).sort((a, b) => b.length - a.length)) {
    if (!norm.startsWith(root + path.sep)) continue;
    const name = norm.slice(root.length + 1).split(path.sep)[0];
    if (mayBeProject(name)) return name;
    // Not a project of this root (".scratch", "node_modules"): a shallower root may still hold it in a project.
  }
  const h = home ? path.resolve(home) : '';
  if (h && h !== '/' && norm === h) return '~';
  if (h && h !== '/' && norm.startsWith(h + path.sep)) return `~/${norm.slice(h.length + 1)}`;
  return norm;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function oneLine(s: string, max = 140): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

function rel(p: string, cwd: string): string {
  if (!p) return '';
  if (cwd && p.startsWith(cwd + '/')) return p.slice(cwd.length + 1);
  return p;
}

/** One plain-English line describing a tool call. */
export function describeTool(tool: string, input: Record<string, unknown> | undefined, cwd = ''): string {
  const i = input ?? {};
  const file = rel(str(i.file_path) || str(i.notebook_path) || str(i.path), cwd);
  switch (tool) {
    case 'Read': return `Reading ${file}`;
    case 'Write': return `Writing ${file}`;
    case 'Edit':
    case 'MultiEdit': return `Editing ${file}`;
    case 'NotebookEdit': return `Editing notebook ${file}`;
    case 'Bash': return `Running: ${oneLine(str(i.description) || str(i.command), 120)}`;
    case 'Grep': return `Searching for "${oneLine(str(i.pattern), 60)}"${file ? ` in ${file}` : ''}`;
    case 'Glob': return `Finding files ${str(i.pattern)}`;
    case 'WebFetch': return `Fetching ${str(i.url)}`;
    case 'WebSearch': return `Searching the web: ${oneLine(str(i.query), 80)}`;
    case 'Agent':
    case 'Task': return `Starting ${str(i.subagent_type) || 'sub'}agent: ${oneLine(str(i.description), 80)}`;
    case 'TodoWrite': return 'Updating the to-do list';
    case 'TaskCreate': return `Adding task: ${oneLine(str(i.subject) || str(i.description), 80)}`;
    case 'TaskUpdate': return `Updating task ${str(i.taskId)}${i.status ? ` → ${str(i.status)}` : ''}`;
    case 'ToolSearch': return `Looking up tools: ${oneLine(str(i.query), 60)}`;
    case 'Skill': return `Using skill ${str(i.skill)}`;
    case 'SendUserFile': {
      const names = (Array.isArray(i.files) ? i.files : []).filter((f): f is string => typeof f === 'string').map((f) => f.split('/').pop() || f);
      return `Sent you ${names.length === 1 ? names[0] : `${names.length} files`}`;
    }
    // Ask Claude: the bridge mod's two tools.
    case 'mcp__codeworks-bridge__ask_claude_answer': return `Answered your question ${oneLine(str(i.id), 40)} (Ask AI)`;
    case 'mcp__codeworks-bridge__ask_claude_helper': return `A helper is looking into your question ${oneLine(str(i.id), 40)} (Ask AI)`;
    // Error cleanup: the bridge mod's two Error inbox tools.
    case 'mcp__codeworks-bridge__error_inbox_list': return "Reading this project's open errors (Error inbox)";
    // The Code window: the bridge mod's read-only editor tool.
    case 'mcp__codeworks-bridge__editor_state': return "Reading what is open in this project's Code window";
    case 'mcp__codeworks-bridge__error_inbox_mark': {
      const ids = (Array.isArray(i.ids) ? i.ids : []).slice(0, 10).map((x) => `#${oneLine(String(x), 12)}`);
      const more = Array.isArray(i.ids) && i.ids.length > 10 ? ` and ${i.ids.length - 10} more` : '';
      return `Marking ${ids.join(', ') || 'errors'}${more} ${str(i.status) === 'ignored' ? 'ignored' : 'fixed'} (Error inbox)`;
    }
    // Waiting On You: the bridge mod's three tools.
    case 'mcp__codeworks-bridge__waiting_on_you_add': return `Added to your Waiting On You window: ${oneLine(str(i.title), 80)}`;
    case 'mcp__codeworks-bridge__waiting_on_you_update': {
      const id = oneLine(str(i.id), 40);
      return `${i.answer !== undefined ? `Answered you on ${id}` : i.done === true ? `Marked ${id} done` : `Updated ${id}`} (Waiting On You)`;
    }
    case 'mcp__codeworks-bridge__waiting_on_you_list': return 'Looking at your Waiting On You window';
    default:
      if (tool.startsWith('mcp__')) return `Using ${tool.split('__').slice(1).join(' › ')}`;
      return `Using ${tool}`;
  }
}

/** Truncate oversized string fields so a single event never exceeds MAX_PAYLOAD_BYTES. */
export function capPayload(p: unknown, limit = MAX_PAYLOAD_BYTES): unknown {
  const json = JSON.stringify(p);
  if (json === undefined || json.length <= limit) return p;
  const perField = Math.max(2048, Math.floor(limit / 8));
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === 'string') return v.length > perField ? v.slice(0, perField) + `\n…[truncated ${v.length - perField} chars]` : v;
    if (depth > 6 || v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.slice(0, 200).map((x) => walk(x, depth + 1));
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, depth + 1)]));
  };
  const capped = walk(p, 0);
  return JSON.stringify(capped).length <= limit ? capped : { truncated: true, preview: json.slice(0, limit - 200) };
}

/** Drop fields every event carries that add nothing to the stored payload. */
function slim(p: HookPayload): Record<string, unknown> {
  const { transcript_path: _t, scratchpad_dir: _s, ...rest } = p;
  void _t; void _s;
  return rest;
}

/** `own`: the call is a ConfigChange for a file CodeWorks wrote a moment ago (routes/hooks.ts decides). */
export function normalizeHook(p: HookPayload, roots: ProjectRoots, now = Date.now(), own = false): NewCwEvent {
  const name = str(p.hook_event_name);
  const kind = KIND[name] ?? (name ? name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase() : 'unknown');
  const cwd = str(p.cwd);
  const tool = str(p.tool_name);
  const agentId = str(p.agent_id);
  const agent = agentId ? `${str(p.agent_type) || 'agent'}:${agentId}` : 'main';
  let summary: string;

  switch (name) {
    case 'UserPromptSubmit': {
      const prompt = str(p.prompt);
      if (prompt.startsWith('<task-notification>')) {
        const tag = (t: string) => new RegExp(`<${t}>([\\s\\S]*?)</${t}>`).exec(prompt)?.[1]?.trim() ?? '';
        summary = `Background task ${tag('status') || 'update'}: ${oneLine(tag('summary') || tag('task-id'), 120)}`;
      } else summary = `Prompt: ${oneLine(prompt)}`;
      break;
    }
    case 'PreToolUse': summary = describeTool(tool, p.tool_input, cwd); break;
    case 'PostToolUse': summary = `${describeTool(tool, p.tool_input, cwd)} — done`; break;
    case 'PostToolUseFailure': summary = `${tool} failed: ${oneLine(str(p.error), 100)}`; break;
    case 'PermissionRequest': summary = `Asking permission: ${describeTool(tool, p.tool_input, cwd)}`; break;
    case 'Notification': summary = oneLine(str(p.message)) || 'Notification'; break;
    case 'Stop': summary = 'Finished responding'; break;
    case 'StopFailure': summary = `Stopped with an error: ${oneLine(str(p.error) || str(p.reason) || 'unknown')}`; break;
    case 'SubagentStart': summary = `Subagent started: ${str(p.agent_type) || agentId}`; break;
    case 'SubagentStop': summary = str(p.agent_type) ? `Subagent finished: ${str(p.agent_type)}` : 'Internal helper finished'; break;
    case 'TaskCreated': summary = `Task added: ${oneLine(str(p.task_subject) || str(p.subject) || str(p.description) || str(p.task_id))}`; break;
    case 'TaskCompleted': summary = `Task done: ${oneLine(str(p.task_subject) || str(p.subject) || str(p.task_id))}`; break;
    case 'PreCompact': summary = `Compacting context (${str(p.trigger) || 'auto'})`; break;
    case 'PostCompact': summary = 'Context compacted'; break;
    case 'SessionStart': summary = `Session started (${str(p.source) || 'startup'})`; break;
    case 'SessionEnd': summary = `Session ended (${str(p.reason) || 'exit'})`; break;
    case 'CwdChanged': summary = `Changed directory to ${str(p.new_cwd) || str(p.cwd)}`; break;
    case 'GuardRefused': summary = `Session guard refused: ${oneLine(str(p.tool_input?.command), 120)}`; break;
    case 'Elicitation': summary = elicitationSummary(p); break;
    case 'PermissionDenied': summary = permissionDeniedSummary(p, describeTool(tool, p.tool_input, cwd)); break;
    case 'InstructionsLoaded': summary = instructionsSummary(p, cwd); break;
    case 'ConfigChange': summary = configChangeSummary(p, cwd, own); break;
    case 'FileChanged': summary = fileChangedSummary(p, cwd); break;
    default: summary = name || 'Unknown hook event';
  }
  const stored = name === 'Elicitation' ? elicitationPayload(slim(p)) : name === 'PermissionDenied' ? permissionDeniedPayload(slim(p)) : slim(p);

  return {
    ts: now,
    session_id: str(p.session_id),
    project: projectOf(cwd, roots),
    agent,
    kind,
    summary,
    payload: capPayload(own && name === 'ConfigChange' && str(p.source) === 'user_settings' ? { ...stored, by_codeworks: true } : stored),
  };
}
