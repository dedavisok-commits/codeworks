import { useEffect } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { captureStartLink, takeStartLink } from '../../win/nav';
import { parseStartLink, resolveStart, START_LONG } from './link';

/**
 * Start links (slot topbar.item, drawn once the person is signed in and only while the feature is on): turns a captured
 * `#start?...` address into an opened New session dialog, filled in and NOT started. It calls no start route; the one call it makes
 * is the folder check (GET /api/start-links/check), so the banner can say a folder can't be used before Start. The dialog does the rest.
 */
export function OpenLink() {
  useEffect(() => {
    let live = true;
    const open = async (hash: string) => {
      const link = parseStartLink(hash);
      if (!link) return;
      const st = useApp.getState();
      let loadNote = '';
      if (!st.projects.length) { try { await st.loadProjects(); } catch { loadNote = "CodeWorks couldn't load the project list, so no folder was picked from the link."; } }
      const r = resolveStart(link, loadNote ? [] : useApp.getState().projects);
      const notes = [...link.notes, ...(loadNote ? [loadNote] : r.notes)];
      let folder = r.folder;
      if (folder) {
        try {
          const c = await api<{ ok: boolean; why?: string }>(`/api/start-links/check?folder=${encodeURIComponent(folder)}`);
          if (!c.ok) { notes.push(`${c.why || "A session can't start in that folder."}`); folder = undefined; }
        } catch { notes.push("CodeWorks couldn't check the folder from the link, so none was picked."); folder = undefined; }
      }
      if (!live) return;
      window.dispatchEvent(new CustomEvent('cw-new-session', { detail: { link: { folder, prompt: link.prompt, mode: link.mode, notes, long: link.prompt.length > START_LONG } } }));
    };
    const waiting = takeStartLink();
    if (waiting) void open(waiting);
    // A link followed inside an open CodeWorks only changes the address part.
    const onHash = () => { if (captureStartLink(location.hash)) { const h = takeStartLink(); if (h) void open(h); } };
    window.addEventListener('hashchange', onHash);
    return () => { live = false; window.removeEventListener('hashchange', onHash); };
  }, []);
  // Nothing to see: a hidden marker (the accessibility check wants every part of a slot to draw something).
  return <span role="none" hidden data-testid="start-link-opener" />;
}
