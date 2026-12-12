import fs from 'node:fs';
import type { Ctx } from '../../ctx.js';
import type { HandoffCheck, SessionView } from '../../lib/state.js';
import { HANDOFF_SHOW_BYTES, HANDOFF_WATCH_MS, readHeadInfo } from '../../routes/handoffs.js';
import { boxOfView } from '../../services/remote/sessionBox.js';
import { featureOn } from '../loader.js';
import { checkHandoff } from './check.js';

/**
 * The cold-start check as the handoff flow uses it. `checkOf` reads the handoff file (only when its size or time changed since the
 * last look), checks it and keeps the findings on the session's handoff record, so they survive a restart and the banner can show
 * them; `checkHolds` is what the fresh clear asks (services/handoffFresh.ts due()): true while a blocking finding stands and the
 * person has not cleared anyway. A changed file is checked again and its override is gone. A link, a hard link or a non-plain file is held (it can't be read safely). Never throws.
 */
export function checkOf(ctx: Ctx, v: SessionView): HandoffCheck | null {
  try {
    const h = v.handoff;
    if (!featureOn('handoff-check') || !h?.writtenAt || h.next || boxOfView(v)) return null;
    const now = Date.now();
    const keep = h.check?.fixAts ? { fixAts: h.check.fixAts } : {};
    const save = (c: HandoffCheck) => { ctx.sessions.setHandoff(v.id, { ...(ctx.sessions.get(v.id)?.handoff ?? h), check: c }); return c; };
    let st: fs.Stats;
    try { st = fs.lstatSync(h.file); } catch (e) {
      // ENOENT: it was there and is gone (say so once). Any other error: it exists but can't be looked at.
      const gone = (e as NodeJS.ErrnoException).code === 'ENOENT';
      const blocks = [gone ? 'the handoff file is gone' : 'the handoff file could not be read'];
      return h.check?.mtime === 0 && h.check.blocks[0] === blocks[0] ? h.check : save({ mtime: 0, size: 0, at: now, blocks, warns: [], ...keep });
    }
    if (h.check && h.check.mtime === st.mtimeMs && h.check.size === st.size) return h.check;
    const r = readHeadInfo(h.file, HANDOFF_SHOW_BYTES + 1);
    if (!r.buf) {
      const why = r.why === 'link' ? 'it is a link' : r.why === 'hard-link' ? 'it has a second name' : r.why === 'not-file' ? 'it is not a plain file' : 'it could not be opened';
      return save({ mtime: st.mtimeMs, size: st.size, at: now, blocks: [`the file could not be read safely (${why})`], warns: [], ...keep });
    }
    const f = checkHandoff(r.buf.subarray(0, HANDOFF_SHOW_BYTES).toString('utf8'), { folder: (v as { launch?: { cwd?: string } }).launch?.cwd ?? v.cwd });
    const warns = [...f.warns, ...(r.buf.length > HANDOFF_SHOW_BYTES ? ['only the first 256 KB of the file were checked'] : [])];
    // Size and time from the descriptor that was read, so a write between the stat and the read is seen at the next look.
    return save({ mtime: r.mtimeMs, size: r.size, at: now, blocks: f.blocks, warns, ...keep });
  } catch { return null; }
}

/** A fresh handoff the check can still hold: written, not carried on, not failed or done, and inside the watch time. */
export function pendingFresh(v: SessionView, now = Date.now()): boolean {
  const h = v.handoff;
  return !!h && h.mode === 'fresh' && !!h.writtenAt && !h.next && (!h.fresh || h.fresh.state === 'waiting') && now - h.askedAt <= HANDOFF_WATCH_MS;
}

/** True when a fresh clear must wait: the check found something that blocks and the person has not said Clear anyway. */
export function checkHolds(ctx: Ctx, v: SessionView): boolean {
  const c = checkOf(ctx, v);
  return !!c && c.blocks.length > 0 && c.override !== true;
}
