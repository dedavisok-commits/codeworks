import type { Ctx } from '../../ctx.js';
import { scanRootsOf } from '../../services/projects.js';
import { projectFolderOf } from '../../services/sessions.js';
import { historyIndex } from '../../services/transcripts.js';
import { correctionLine, type Said } from './service.js';

/**
 * What the owner typed to one project's sessions, from CodeWorks' own transcript index (History): the newest sessions of that project,
 * the user's own messages only (no Claude replies, no tool output, no notices; the accumulator already sets those apart). Only sessions
 * whose real folder maps to this very project folder count (two projects of the same name under different roots stay apart). Nothing is
 * read for any other project, and nothing here leaves the server except through the person-only route. Sessions on other boxes are not
 * in this index. A failure reads as "nothing found", never an error.
 *
 * Only the lines that look like corrections are kept, per session, keyed by the session's id, last activity and message count, so a
 * session that did not change is not read again. The least recently used sessions are dropped past SESSION_CACHE.
 */
export const MAX_SESSIONS = 40;
export const SESSION_CACHE = 400;
const LOOKBACK_MS = 90 * 86_400_000;

interface Kept { key: string; said: Said[] }
const kept = new Map<string, Kept>();
const touch = (id: string, v: Kept) => { kept.delete(id); kept.set(id, v); while (kept.size > SESSION_CACHE) kept.delete(kept.keys().next().value as string); };

export async function collectSaid(ctx: Ctx, project: { name: string; path: string }, now = Date.now()): Promise<{ said: Said[]; sessions: number }> {
  try {
    const idx = historyIndex(ctx);
    const roots = scanRootsOf(ctx.settings.get());
    const listed = await idx.list({ project: project.name, limit: 120, hideTests: true });
    const recent = listed.sessions
      .filter((s) => now - s.lastActivity <= LOOKBACK_MS && projectFolderOf(s.cwd, roots)?.path === project.path)
      .slice(0, MAX_SESSIONS);
    const said: Said[] = [];
    for (const s of recent) {
      const key = `${s.lastActivity}:${s.messageCount}`;
      let k = kept.get(s.id);
      if (k && k.key === key) touch(s.id, k);
      else {
        const d = await idx.detail(s.id, 2000);
        k = { key, said: [] };
        if (d) for (const m of d.messages) if (m.role === 'user' && m.text && correctionLine(m.text)) k.said.push({ text: m.text.slice(0, 2000), ts: m.ts, session: s.id });
        touch(s.id, k);
        await new Promise((r) => setImmediate(r)); // let requests through between big files
      }
      said.push(...k.said);
    }
    return { said, sessions: recent.length };
  } catch { return { said: [], sessions: 0 }; }
}

export function forgetCache(): void { kept.clear(); }
