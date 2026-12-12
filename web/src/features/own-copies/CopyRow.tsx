import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { SlotProps } from '../types';

/** What the row sends as this feature's part of the start (POST /api/sessions parts['own-copies']). */
export interface CopyAsk { copy: true }
export const FILES_ONLY = 'A copy separates files only: the project\'s ports, databases and other services are still shared.';

/**
 * New session's "Work in its own copy" row (slot newSession.row): the session starts in a git worktree of the project on a
 * branch of its own, so it can't overwrite another session's edits in the project. Off with the reason when the folder's
 * project can't have one (not a git repository with a commit, a copy already, a coordinator session).
 */
export default function CopyRow({ folder, project, value, setValue, coordinator }: SlotProps['newSession.row']) {
  const where = folder || project;
  const [check, setCheck] = useState<{ ok: boolean; why?: string } | null>(null);
  useEffect(() => {
    let live = true;
    setCheck(null);
    if (!where) return;
    api<{ ok: boolean; why?: string }>(`/api/own-copies/check?folder=${encodeURIComponent(where)}`)
      .then((r) => { if (live) setCheck(r); }).catch((e: Error) => { if (live) setCheck({ ok: false, why: e.message }); });
    return () => { live = false; };
  }, [where]);
  const why = coordinator ? "A coordinator session works in the project itself (its coder's work goes there)." : !where ? 'Pick a folder first.' : check && !check.ok ? check.why : null;
  const on = !!(value && typeof value === 'object' && (value as CopyAsk).copy === true);
  // A pick that can't be used any more (another folder, Coordinator ticked) is taken back.
  useEffect(() => { if (on && (why || !check)) setValue(undefined); }, [on, why, check, setValue]);
  const usable = !why && !!check?.ok;
  return (
    <div data-testid="own-copy-row" style={{ display: 'grid', gap: 2 }}>
      <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <input type="checkbox" checked={on && usable} disabled={!usable} onChange={(e) => setValue(e.target.checked ? ({ copy: true } satisfies CopyAsk) : undefined)} data-testid="own-copy-check" />
        Work in its own copy (a git worktree on its own branch)
      </label>
      <span className="muted" style={{ fontSize: '0.85em' }} data-testid="own-copy-note">
        {why ?? (check ? `Another session in this project can't overwrite its edits, nor it theirs. You merge or remove the copy from the Changes window's Own copy tab. ${FILES_ONLY}` : 'Checking the folder…')}
      </span>
    </div>
  );
}
