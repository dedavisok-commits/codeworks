import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import { CLAUDE_DIR, TRANSCRIPTS_DIR } from '../config.js';
import { SECOND } from './accounts.js';
import { scanRootsOf } from './projects.js';
import { projectFolderOf } from './sessions.js';
import { parseArtifactUrl, recordPublish, oneLine, ensureStore, writeAtomic, StoreError } from './artifacts.js';

/**
 * The one-time pass over a project's own session transcripts that adds a link-only version for every artifact publish
 * made before the Artifacts window existed (a publish since is caught by the bridge mod as it happens). The page and
 * files of an old publish are gone with the session, so these versions only have the link, the time, the title and the
 * session. One project only, and only a folder that is a project itself (never a project root or a folder inside a
 * project): a transcript counts when its folder is named for the project and the project its first recorded working
 * folder is in (projectFolderOf) is exactly this one. So a name that merely starts the same, such as ~/projects/test-x
 * for ~/projects/test, doesn't count, and neither does a project nested inside this one (its transcripts are its own).
 * Both Claude accounts' transcript folders are read (the main one's, and the second one's when it exists), each with
 * these same checks. Writes <project>/.codeworks/artifacts/backfill.json when done, so it never runs twice; an error ends the pass
 * quietly and it is tried again after the next server start.
 */

const MAX_FILES = 5000;
const MAX_LINE = 8 * 1024 * 1024;
const MAX_DEPTH = 4;
const URL_IN_TEXT = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9_-]{6,64}/;

export const slugOf = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-');

const running = new Set<string>();
const failed = new Set<string>(); // not tried again until the server restarts

const backfillFile = (project: string) => path.join(project, '.codeworks', 'artifacts', 'backfill.json');

/** 'done' once backfill.json is there, 'running' while the pass works, else 'never'. */
export function backfillState(project: string): { state: 'never' | 'running' | 'done'; found: number } {
  try {
    const st = fs.lstatSync(backfillFile(project));
    if (st.isFile() && st.size < 1_000_000) {
      const j = JSON.parse(fs.readFileSync(backfillFile(project), 'utf8')) as { found?: unknown };
      return { state: 'done', found: typeof j.found === 'number' ? j.found : 0 };
    }
  } catch { /* none yet */ }
  return { state: running.has(project) ? 'running' : 'never', found: 0 };
}

/** Is `project` a project folder itself (its real path, and the project projectFolderOf finds for it)? */
const isProjectItself = (ctx: Pick<Ctx, 'settings'>, project: string): boolean => {
  try { return fs.realpathSync(project) === project && projectFolderOf(project, scanRootsOf(ctx.settings.get()))?.path === project; } catch { return false; }
};

export interface BackfillOptions {
  /** Tests: the transcripts folders to read, in place of the accounts' own (give both accounts' here). */
  transcriptsDirs?: string[];
}

/**
 * The folders holding the session transcripts: the main account's projects folder and, when it exists, the second
 * account's (a session can run on either). `ctx.transcriptsDir` (tests) or CODEWORKS_TRANSCRIPTS_DIR stand for the main
 * one, and then the real second account's folder is not read. A folder that is the same as one already listed (the second
 * account's projects folder is linked to the main one's) is read once.
 */
export function transcriptRoots(ctx: Pick<Ctx, 'transcriptsDir'>, opts: BackfillOptions = {}): string[] {
  const listed = opts.transcriptsDirs
    ?? (ctx.transcriptsDir ? [ctx.transcriptsDir]
      : TRANSCRIPTS_DIR === path.join(CLAUDE_DIR, 'projects') ? [TRANSCRIPTS_DIR, path.join(SECOND.dir, 'projects')] : [TRANSCRIPTS_DIR]);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const d of listed) {
    let real: string;
    try { real = fs.realpathSync(d); } catch { continue; }
    if (seen.has(real)) continue;
    seen.add(real);
    out.push(d);
  }
  return out;
}

/** The transcript files of the project: the .jsonl files in its folders, and those under a subagents folder below them (to depth 4). */
function transcriptFiles(roots: string[], project: string): string[] {
  const slug = slugOf(project);
  const out: string[] = [];
  for (const root of roots) collectFiles(root, slug, out);
  return out.sort();
}

function collectFiles(root: string, slug: string, out: string[]): void {
  let names: fs.Dirent[];
  try { names = fs.readdirSync(root, { withFileTypes: true }); } catch { return; }
  const walk = (dir: string, depth: number, inSub: boolean) => {
    if (out.length >= MAX_FILES || depth > MAX_DEPTH) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= MAX_FILES) return;
      if (e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isFile() && e.name.endsWith('.jsonl') && (depth === 1 || inSub)) out.push(full);
      else if (e.isDirectory() && (depth === 1 ? true : inSub || e.name === 'subagents')) walk(full, depth + 1, inSub || e.name === 'subagents');
    }
  };
  for (const d of names) {
    if (!d.isDirectory() || d.isSymbolicLink()) continue;
    if (d.name === slug || d.name.startsWith(`${slug}-`)) walk(path.join(root, d.name), 1, false);
  }
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Stream a file's lines, skipping any over 8 MB without ever holding it whole (the bytes of a line are kept only while
 * it is under the limit; past it the rest of that line is read and dropped). `fn` returns false to stop.
 */
export async function eachLine(file: string, fn: (line: string) => boolean | void, maxLine = MAX_LINE): Promise<void> {
  const stream = fs.createReadStream(file, { highWaterMark: 1024 * 1024 });
  let parts: Buffer[] = [];
  let held = 0;
  let skipping = false;
  /** The line held so far, ended; false when `fn` says stop. */
  const end = (): boolean => {
    const wasSkipping = skipping;
    const buf = parts.length === 1 ? parts[0] : Buffer.concat(parts, held);
    parts = []; held = 0; skipping = false;
    if (wasSkipping) return true;
    let line = buf.toString('utf8');
    if (line.endsWith('\r')) line = line.slice(0, -1);
    return fn(line) !== false;
  };
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      let from = 0;
      while (from < chunk.length) {
        const nl = chunk.indexOf(10, from);
        const stop = nl < 0 ? chunk.length : nl;
        if (!skipping) {
          if (held + (stop - from) > maxLine) { skipping = true; parts = []; held = 0; }
          else if (stop > from) { parts.push(chunk.subarray(from, stop)); held += stop - from; }
        }
        if (nl < 0) break;
        if (!end()) return;
        from = nl + 1;
      }
    }
    if (held || skipping) end();
  } finally { stream.destroy(); }
}

/** The first `cwd` the transcript records, or null. */
async function cwdOf(file: string): Promise<string | null> {
  let cwd: string | null = null;
  await eachLine(file, (line) => {
    if (!line.includes('"cwd"')) return;
    try { const o = JSON.parse(line) as unknown; if (isObj(o) && typeof o.cwd === 'string') { cwd = o.cwd; return false; } } catch { /* not JSON */ }
  });
  return cwd;
}

interface Found { sessionId: string; toolUseId: string; url: string; at: number; title: string; inputTitle: string; description: string; version?: number | string; fileName: string }

const textOf = (c: unknown): string => {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (isObj(b) && typeof b.text === 'string' ? b.text : '')).join('\n');
  return '';
};

/** The Artifact publishes in one transcript file, each paired with its result. */
async function publishesIn(file: string): Promise<Found[]> {
  const uses = new Map<string, { input: Json; at: number }>();
  const found: Found[] = [];
  const sessionId = path.basename(file, '.jsonl');
  await eachLine(file, (line) => {
    // Only user and assistant lines hold the real calls and results; the cheap text test first keeps the parse rare.
    const call = line.includes('"Artifact"');
    const result = !call && line.includes('"tool_result"') && line.includes('claude.ai/');
    if (!call && !result) return;
    let o: unknown;
    try { o = JSON.parse(line); } catch { return; }
    if (!isObj(o) || (o.type !== 'user' && o.type !== 'assistant') || !isObj(o.message) || !Array.isArray(o.message.content)) return;
    const at = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN;
    for (const b of o.message.content as unknown[]) {
      if (!isObj(b)) continue;
      if (b.type === 'tool_use' && b.name === 'Artifact' && typeof b.id === 'string' && isObj(b.input)) {
        const input = b.input;
        if ((input.action ?? 'publish') === 'publish' && input.asset !== true) uses.set(b.id, { input, at });
      } else if (b.type === 'tool_result' && typeof b.tool_use_id === 'string' && uses.has(b.tool_use_id)) {
        const use = uses.get(b.tool_use_id)!;
        if (b.is_error === true) continue;
        const res = isObj(o.toolUseResult) ? o.toolUseResult : {};
        const text = textOf(b.content);
        const raw = typeof res.url === 'string' ? res.url : (URL_IN_TEXT.exec(text)?.[0] ?? (typeof use.input.url === 'string' ? use.input.url : ''));
        const url = parseArtifactUrl(raw);
        if (!url) continue;
        const when = Number.isFinite(at) ? at : use.at;
        if (!Number.isFinite(when)) continue;
        const fileName = typeof use.input.file_path === 'string' ? path.basename(use.input.file_path) : '';
        found.push({
          sessionId: typeof o.sessionId === 'string' ? o.sessionId : sessionId, toolUseId: b.tool_use_id, url: url.url, at: when,
          title: oneLine(res.title, 200), inputTitle: oneLine(use.input.title, 200), description: oneLine(use.input.description, 1000),
          ...(typeof res.version === 'number' || typeof res.version === 'string' ? { version: res.version } : {}), fileName,
        });
        uses.delete(b.tool_use_id);
      }
    }
  });
  return found;
}

/**
 * Run the pass for one project now and wait for it (the window starts it with startBackfill and doesn't wait). Resolves
 * with the number of publishes found; a pass already running for the project is not started twice.
 */
export async function runBackfill(ctx: Ctx, project: string, opts: BackfillOptions = {}): Promise<number> {
  if (running.has(project) || !isProjectItself(ctx, project)) return 0;
  running.add(project);
  try {
    const found: Found[] = [];
    const files = transcriptFiles(transcriptRoots(ctx, opts), project);
    const roots = scanRootsOf(ctx.settings.get());
    for (const f of files) {
      const cwd = await cwdOf(f);
      // The project the session worked in must be this one exactly (not a nested project, not a sibling named alike).
      if (!cwd || !path.isAbsolute(cwd) || projectFolderOf(cwd, roots)?.path !== project) continue;
      found.push(...await publishesIn(f));
    }
    // The same call seen in two transcripts (the accounts share some) counts once.
    const seenCalls = new Set<string>();
    found.splice(0, found.length, ...found.filter((p) => { const k = `${p.url}\0${p.toolUseId}`; if (seenCalls.has(k)) return false; seenCalls.add(k); return true; }));
    found.sort((a, b) => a.at - b.at);
    for (const p of found) {
      try {
        await recordPublish(project, {
          url: p.url, sessionId: p.sessionId, sessionName: ctx.sessions.get(p.sessionId)?.name ?? '', toolUseId: p.toolUseId,
          title: p.title, inputTitle: p.inputTitle, description: p.description, version: p.version, fileName: p.fileName, at: p.at, source: 'transcript', linkOnly: true,
        });
      } catch (e) {
        // One artifact that can't take another version (an unreadable record, its version cap) doesn't stop the rest.
        if (!(e instanceof StoreError)) throw e;
      }
    }
    writeAtomic(path.join(ensureStore(project), 'backfill.json'), JSON.stringify({ v: 1, doneAt: Date.now(), files: files.length, found: found.length }));
    ctx.bus.broadcast({ t: 'artifacts', project });
    return found.length;
  } catch {
    failed.add(project);
    return 0;
  } finally { running.delete(project); }
}

/** Start the pass in the background when the project has never had it (and it hasn't failed since the server started). */
export function startBackfill(ctx: Ctx, project: string): void {
  if (running.has(project) || failed.has(project) || !isProjectItself(ctx, project) || backfillState(project).state === 'done') return;
  void runBackfill(ctx, project);
}
