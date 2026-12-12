import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from '../config.js';
import { readRegularFile } from './boardWatcher.js';
import { sentFilesOf, type SentFile } from '../lib/transcript.js';

/**
 * Files Claude sent the owner with SendUserFile. That tool delivers to the Claude app's view of the session only, so
 * CodeWorks shows them in the Conversation window too. Only a file the session's own transcript shows it sent is ever
 * served: it is looked up by the tool call's id, never by a path from the browser. The first time a file is served a
 * private copy is kept in ~/.codeworks/sent-files, because the originals usually sit in Claude's /tmp scratch folder,
 * which gets cleared.
 */

export const MAX_SENT_BYTES = 50 * 1024 * 1024;
const COPIES_BUDGET = 1024 * 1024 * 1024;

const TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.csv': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8', '.json': 'application/json', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
};

/** How to serve a file by its name: known types inline, anything else (HTML included) as a download. */
export function contentTypeOf(name: string): { type: string; inline: boolean; sandbox: boolean } {
  const ext = path.extname(name).toLowerCase();
  const type = TYPES[ext];
  if (!type) return { type: 'application/octet-stream', inline: false, sandbox: true };
  // Sandboxed so an SVG or text file opened in its own tab can't run script as CodeWorks; Chrome's PDF viewer
  // refuses to run in a sandboxed document, and a PDF can't script the page anyway.
  return { type, inline: true, sandbox: ext !== '.pdf' };
}

const found = new Map<string, SentFile[]>(); // transcript + tool id → files; transcripts are append-only, so this never goes stale

/** The files of the SendUserFile call `toolId` in this transcript, or null when there is no such call. */
export async function findSentFiles(transcript: string, toolId: string): Promise<SentFile[] | null> {
  const key = `${transcript}\n${toolId}`;
  const hit = found.get(key);
  if (hit) return hit;
  const raw = await fs.promises.readFile(transcript, 'utf8');
  const needle = `"id":"${toolId}"`;
  for (let at = raw.indexOf(needle); at >= 0;) {
    const start = raw.lastIndexOf('\n', at) + 1;
    const nl = raw.indexOf('\n', at);
    const end = nl < 0 ? raw.length : nl;
    try {
      const rec = JSON.parse(raw.slice(start, end)) as { type?: string; isSidechain?: boolean; message?: { content?: unknown } };
      // Only the conversation's own line, as the Conversation window reads it: Claude Code 2.1.300 also logs each
      // request it sends ("api-request-blob"), sometimes first, with the call's input as the model wrote it.
      if (rec.type !== 'assistant' || rec.isSidechain === true) throw 0;
      const blocks = rec.message?.content;
      for (const b of Array.isArray(blocks) ? blocks : []) {
        const t = b as { type?: string; id?: string; name?: string; input?: unknown };
        if (t.type === 'tool_use' && t.id === toolId && t.name === 'SendUserFile' && t.input && typeof t.input === 'object') {
          const files = sentFilesOf(toolId, t.input as Record<string, unknown>);
          if (found.size > 500) found.delete(found.keys().next().value!);
          found.set(key, files);
          return files;
        }
      }
    } catch { /* not this line */ }
    at = nl < 0 ? -1 : raw.indexOf(needle, end);
  }
  return null;
}

/** Folders CodeWorks never serves from, whatever a transcript says: its own data, and keys and credentials. */
function refused(file: string, dataDir: string): boolean {
  let real: string;
  try { real = path.join(fs.realpathSync(path.dirname(file)), path.basename(file)); } catch { return true; }
  const home = os.homedir();
  const deny = [dataDir, path.join(home, '.ssh'), path.join(home, '.gnupg'), path.join(home, '.aws'), path.join(home, '.config', 'gcloud')];
  if (deny.some((d) => real === d || real.startsWith(d + path.sep))) return true;
  return path.basename(real) === '.credentials.json';
}

/** The bytes of a sent file: the kept copy, else the original (then kept). Null when it is gone or not allowed. */
export function readSentFile(sessionId: string, f: SentFile, dataDir = DATA_DIR): Buffer | null {
  const ext = path.extname(f.name).toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 10);
  const root = path.join(dataDir, 'sent-files');
  const dir = path.join(root, sessionId.replace(/[^\w-]/g, ''));
  const copy = path.join(dir, `${f.tool.replace(/[^\w-]/g, '')}-${f.index}${ext}`);
  const kept = readRegularFile(copy, MAX_SENT_BYTES);
  if (kept) return kept;
  if (refused(f.path, dataDir)) return null;
  const buf = readRegularFile(f.path, MAX_SENT_BYTES);
  if (!buf) return null;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${copy}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, buf, { mode: 0o600 });
    fs.renameSync(tmp, copy);
    pruneCopies(root);
  } catch { /* the copy is a convenience: still serve the original */ }
  return buf;
}

/** Keep the copies under a budget, dropping the oldest first. */
export function pruneCopies(root: string, budget = COPIES_BUDGET) {
  const all: Array<{ file: string; size: number; mtime: number }> = [];
  let dirs: string[];
  try { dirs = fs.readdirSync(root); } catch { return; }
  for (const d of dirs) {
    let names: string[];
    try { names = fs.readdirSync(path.join(root, d)); } catch { continue; }
    for (const n of names) {
      const file = path.join(root, d, n);
      try { const st = fs.lstatSync(file); if (st.isFile()) all.push({ file, size: st.size, mtime: st.mtimeMs }); } catch { /* gone */ }
    }
  }
  let total = all.reduce((n, x) => n + x.size, 0);
  for (const x of all.sort((a, b) => a.mtime - b.mtime)) {
    if (total <= budget) break;
    fs.rmSync(x.file, { force: true });
    total -= x.size;
  }
}
