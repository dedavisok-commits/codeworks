import type { FastifyInstance, FastifyReply } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import { HOME } from '../config.js';
import { FolderProbe, lockedSentence, pathProblem, type SafetyOptions, type Walked } from '../lib/folderSafety.js';
import { projectFolderOf, type SessionFolder } from '../services/sessions.js';
import { scanRootsOf } from '../services/projects.js';
import { profile } from '../profile/index.js';

/**
 * The folder browser (New session › Browse…, an Explorer-style window over the whole computer). One folder
 * per request, its subfolders only (never files, sizes or contents), behind the normal login. GETs only, and they change
 * nothing: no folder is made, nothing is written, recent folders are recorded only when a session starts. Which folders
 * are locked, never listed, or can be picked is decided here (lib/folderSafety.ts); the web keeps no list of its own.
 */

/** About this long per listing; a folder that takes longer comes back partial. */
const BUDGET_MS = 2000;
/** Stop reading a folder after this many entries (files included). */
const MAX_READ = 50_000;
/** At most this many subfolders are sent, sorted by name. */
const MAX_SHOWN = 2000;

export interface FolderEntry {
  name: string;
  path: string;
  hidden: boolean;
  /** Why it is locked: shown with a lock, never opened or picked. */
  locked?: string;
  /** Who owns it, when CodeWorks can't open it. */
  noAccess?: string;
  /** A link to a folder: where it really leads (opening it goes there). */
  link?: string;
  /** A drive of its own: "separate drive, not covered by snapshots", "cleared at restart". */
  mount?: string;
  /** The project's name, when this is a project folder. */
  project?: string;
  pickable: boolean;
  pickWhy?: string;
}
/** The listed folder itself: can a session start here, and as what. */
export interface FolderHere { pickable: boolean; pickWhy?: string; kind: 'project' | 'folder'; project?: string }
/** A recent folder with what it is now (missing ones are dropped). project: the project it is in, if any. */
export interface RecentFolderInfo { path: string; at: number; project?: string; pickable: boolean; pickWhy?: string }

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const CONTROL = /[\u0000-\u001f\u007f]/g;
/** A repository's internals: never listed. */
const GIT = Buffer.from('.git');

/** A name read from disk, as text: ok when it can be shown and used as is; otherwise shown escaped and never opened. */
function nameOf(raw: Buffer): { text: string; ok: true } | { text: string; ok: false; why: string } {
  let text: string;
  try { text = UTF8.decode(raw); } catch {
    return { text: [...raw].map((b) => (b >= 0x20 && b < 0x7f && b !== 0x5c ? String.fromCharCode(b) : `\\x${b.toString(16).padStart(2, '0')}`)).join(''), ok: false, why: "its name isn't plain text, so CodeWorks can't open it safely" };
  }
  if (text.match(CONTROL)) return { text: text.replace(CONTROL, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`), ok: false, why: "its name has control characters, so CodeWorks can't open it safely" };
  return { text, ok: true };
}

/** Run fn over items, a few at a time, until the deadline; the rest get `late`. */
async function eachLimited<T, R>(items: T[], deadline: number, fn: (x: T) => Promise<R>, late: (x: T) => R): Promise<{ out: R[]; ranOut: boolean }> {
  const out = new Array<R>(items.length);
  let next = 0;
  let ranOut = false;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) {
      if (Date.now() > deadline) { ranOut = true; out[i] = late(items[i]); continue; }
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(32, items.length) }, worker));
  return { out, ranOut };
}

/** The listing limits; tests make them small. */
export interface FolderLimits { budgetMs: number; maxRead: number; maxShown: number }

export function folderRoutes(o: SafetyOptions & { limits?: Partial<FolderLimits> } = {}) {
  const home = path.resolve(o.home ?? HOME);
  const lim: FolderLimits = { budgetMs: BUDGET_MS, maxRead: MAX_READ, maxShown: MAX_SHOWN, ...o.limits };
  return async function (app: FastifyInstance, ctx: Ctx) {
    /**
     * Where a folder would start a session, and whether it can: the same checks POST /api/sessions makes
     * (services/sessions.ts startWhy: a folder inside a project as a project folder, which may not be a locked one
     * either; any other folder with pickWhy).
     */
    const startable = (real: string, probe: FolderProbe, roots = scanRootsOf(ctx.settings.get())): FolderHere => {
      const project = projectFolderOf(real, roots) ?? undefined;
      const f: SessionFolder = project ? { real, kind: 'project', project } : { real, kind: 'folder' };
      const why = ctx.sessions.startWhy(f, probe);
      return { pickable: !why, ...(why ? { pickWhy: why } : {}), kind: f.kind, ...(project ? { project: project.name } : {}) };
    };

    /** Who owns a folder (for "it belongs to …"). */
    const ownerOf = (p: string, probe: FolderProbe): string => {
      const st = probe.stat(p);
      return st ? probe.ownerName(st.uid) : 'another user';
    };

    const refuse = (reply: FastifyReply, code: number, error: string, extra: Record<string, unknown> = {}) => reply.code(code).send({ error, ...extra });

    /**
     * The recent folders that still exist, with what they are now. Each is walked first (lib/folderSafety.ts walk), so one
     * that now leads into a network or add-on drive is shown as not usable without anything in the drive being touched.
     */
    const recentInfo = (): RecentFolderInfo[] => {
      const probe = new FolderProbe(o);
      const roots = scanRootsOf(ctx.settings.get());
      const out: RecentFolderInfo[] = [];
      for (const r of ctx.sessions.recentFolders()) {
        if (pathProblem(r.path)) continue;
        const w = probe.walk(r.path);
        if (w.skipped) { out.push({ path: r.path, at: r.at, pickable: false, pickWhy: probe.pickWhy(r.path)! }); continue; }
        if (w.error || w.rest.length) continue; // gone (or no longer reachable)
        const s = startable(w.real, probe, roots);
        out.push({ path: r.path, at: r.at, ...(s.project ? { project: s.project } : {}), pickable: s.pickable, ...(s.pickWhy ? { pickWhy: s.pickWhy } : {}) });
      }
      return out;
    };

    /**
     * One folder's subfolders. ?path= an absolute path (default: the home folder); ?hidden=1 includes dot-folders (the
     * locks apply either way). 400 a path that can't be used, a file or a loop; 403 a locked folder, or one CodeWorks
     * can't open; 404 missing, or a system folder that is never listed.
     */
    app.get('/api/folders', async (req, reply) => {
      const q = req.query as { path?: unknown; hidden?: unknown };
      const asked = typeof q.path === 'string' && q.path !== '' ? q.path : home;
      const bad = pathProblem(asked);
      if (bad) return refuse(reply, 400, bad);
      const showHidden = q.hidden === '1' || q.hidden === 'true';
      const probe = new FolderProbe(o);
      const norm = path.resolve(asked);
      // System folders and network drives are never touched; a locked folder is refused before anything is read in it.
      if (probe.skippedWhy(norm)) return refuse(reply, 404, `${norm} is ${probe.skippedWhy(norm)}; CodeWorks doesn't show it.`);
      // Where it really leads, one folder at a time with lstat and readlink, never into a system folder or a drive. The
      // lock check below resolves it the same way (the probe remembers this walk), so both see the same folder.
      const w = await probe.walkAsync(norm);
      if (w.skipped) return refuse(reply, 404, `${w.real} is ${w.skipped}; CodeWorks doesn't show it.`);
      const locked = probe.lockedWhy(norm);
      if (locked) return refuse(reply, 403, lockedSentence(locked), { locked });
      if (w.error === 'EACCES') { const owner = ownerOf(w.real, probe); return refuse(reply, 403, `CodeWorks can't open this folder: it belongs to ${owner}`, { noAccess: owner }); }
      if (w.error === 'ENOENT') return refuse(reply, 404, `${norm} doesn't exist.`);
      if (w.error === 'ENOTDIR') return refuse(reply, 400, `${norm} is a file, not a folder.`);
      if (w.error === 'ELOOP') return refuse(reply, 400, `${norm} is a link that leads back to itself.`);
      if (w.error || w.rest.length) return refuse(reply, 400, `CodeWorks can't open ${norm} (${w.error ?? 'unknown'}).`);
      let real = w.real;

      // List what is there now: open the folder (never through a link: `real` has none), then check the folder the handle
      // really holds and list through the handle. Swapping a folder for a link to a locked one after the checks above
      // then gets that folder refused, never listed.
      let fh: fs.promises.FileHandle;
      try { fh = await fs.promises.open(real, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW); } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') return refuse(reply, 404, `${real} doesn't exist.`);
        if (code === 'ENOTDIR') return refuse(reply, 400, `${real} is a file, not a folder.`);
        if (code === 'EACCES') { const owner = ownerOf(real, probe); return refuse(reply, 403, `CodeWorks can't open this folder: it belongs to ${owner}`, { noAccess: owner }); }
        if (code === 'ELOOP') return refuse(reply, 409, `${real} changed while CodeWorks was opening it; press Refresh.`);
        return refuse(reply, 400, `CodeWorks can't open ${real} (${code ?? (e as Error).message}).`);
      }
      const deadline = Date.now() + lim.budgetMs;
      let partial = false;
      let capped = false;
      type Raw = { raw: Buffer; text: string; ok: boolean; why?: string; type: 'dir' | 'link' | 'unknown'; walked?: Walked };
      const found: Raw[] = [];
      try {
        const held = `/proc/self/fd/${fh.fd}`;
        let actual: string;
        try { actual = await fs.promises.readlink(held); } catch { return refuse(reply, 400, `CodeWorks can't open ${real}.`); }
        const lockedNow = probe.lockedWhy(actual);
        if (lockedNow) return refuse(reply, 403, lockedSentence(lockedNow), { locked: lockedNow });
        const skippedNow = probe.skippedWhy(actual);
        if (skippedNow) return refuse(reply, 404, `${actual} is ${skippedNow}; CodeWorks doesn't show it.`);
        real = actual;
        let dir: fs.Dir;
        try { dir = await fs.promises.opendir(held, { encoding: 'buffer' as BufferEncoding, bufferSize: 128 }); } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'EACCES') { const owner = ownerOf(real, probe); return refuse(reply, 403, `CodeWorks can't open this folder: it belongs to ${owner}`, { noAccess: owner }); }
          return refuse(reply, 400, `CodeWorks can't open ${real} (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}).`);
        }
        let read = 0;
        try {
          for await (const d of dir) {
            if (++read > lim.maxRead) { capped = true; break; }
            if (Date.now() > deadline) { partial = true; break; }
            const type = d.isDirectory() ? 'dir' : d.isSymbolicLink() ? 'link' : (d.isFile() || d.isFIFO() || d.isSocket() || d.isBlockDevice() || d.isCharacterDevice()) ? null : 'unknown';
            if (!type) continue; // folders only
            const raw = Buffer.isBuffer(d.name) ? d.name : Buffer.from(String(d.name));
            if (raw.equals(GIT)) continue; // a repository's internals are never listed
            if (raw[0] === 0x2e && !showHidden) continue;
            found.push({ raw, type, ...nameOf(raw) });
          }
        } catch { partial = true; } // the folder went away or failed mid-read: what was read so far
      } finally { await fh.close().catch(() => undefined); }

      // Links and unknown types: keep the ones that are (or lead to) folders. A link that leads nowhere, or into a system
      // folder or a drive, is kept too (shown locked, never opened). Nothing in a system folder or a drive is looked at:
      // an entry is checked against the mount table before its lstat, and a link is followed by walking it.
      const typed = await eachLimited(found, deadline, async (f): Promise<Raw | null> => {
        if (f.type === 'dir') return f;
        if (f.ok && probe.skippedWhy(path.join(real, f.text))) return null;
        const full = Buffer.concat([Buffer.from(real === '/' ? '/' : real + '/'), f.raw]);
        const l = await fs.promises.lstat(full).catch(() => null);
        if (!l) return null;
        if (l.isDirectory()) return { ...f, type: 'dir' as const };
        if (!l.isSymbolicLink()) return null;
        if (!f.ok) return { ...f, type: 'link' as const }; // shown escaped and locked, never followed
        const walked = await probe.walkAsync(path.join(real, f.text));
        if (walked.skipped || walked.error || walked.rest.length) return { ...f, type: 'link' as const, walked };
        const s = await fs.promises.stat(walked.real).catch(() => null); // a folder on a local disk now: safe to look at
        return !s || s.isDirectory() ? { ...f, type: 'link' as const, walked } : null;
      }, () => null);
      if (typed.ranOut) partial = true;
      const folders = typed.out.filter((f): f is Raw => !!f && !(f.ok && probe.skippedWhy(path.join(real, f.text))))
        .sort((a, b) => collator.compare(a.text, b.text) || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
      const total = folders.length;
      const shown = folders.slice(0, lim.maxShown);

      const roots = scanRootsOf(ctx.settings.get());
      const late = (f: Raw): FolderEntry => ({ name: f.text, path: path.join(real, f.text), hidden: f.raw[0] === 0x2e, pickable: false, pickWhy: 'CodeWorks ran out of time checking this folder; press Refresh.' });
      const entries = await eachLimited(shown, deadline, async (f): Promise<FolderEntry> => {
        const p = path.join(real, f.text);
        const base = { name: f.text, path: p, hidden: f.raw[0] === 0x2e };
        if (!f.ok) return { ...base, locked: f.why, pickable: false, pickWhy: lockedSentence(f.why!) };
        let target = p;
        let link: string | undefined;
        if (f.type === 'link') {
          const to = f.walked ?? await probe.walkAsync(p);
          if (to.skipped) {
            const why = `a link into ${to.skipped}`;
            return { ...base, link: path.join(to.real, ...to.rest), locked: why, pickable: false, pickWhy: lockedSentence(why) };
          }
          if (to.error || to.rest.length) {
            const says = await fs.promises.readlink(p).catch(() => '');
            return { ...base, link: says || '?', locked: 'a link that leads nowhere', pickable: false, pickWhy: lockedSentence('a link that leads nowhere') };
          }
          target = to.real;
          link = to.real;
        }
        const est = await fs.promises.stat(target).catch(() => null);
        probe.remember(target, est);
        const mount = probe.mountNote(target);
        const extra = { ...(link ? { link } : {}), ...(mount ? { mount } : {}) };
        // A link is locked when where it leads is: a link to ~/.ssh shows the lock, whatever its own name.
        const lockedWhy = probe.lockedWhy(p) ?? (link ? probe.lockedWhy(target) : null);
        if (lockedWhy) return { ...base, ...extra, locked: lockedWhy, pickable: false, pickWhy: lockedSentence(lockedWhy) };
        if (!est) return { ...base, ...extra, pickable: false, pickWhy: `${p} can't be looked at.` };
        const proj = projectFolderOf(target, roots);
        const isProject = proj?.path === target ? { project: proj.name } : {};
        const canOpen = await fs.promises.access(target, fs.constants.R_OK | fs.constants.X_OK).then(() => true, () => false);
        if (!canOpen) {
          const owner = probe.ownerName(est.uid);
          return { ...base, ...extra, ...isProject, noAccess: owner, pickable: false, pickWhy: `CodeWorks can't open this folder: it belongs to ${owner}` };
        }
        const s = startable(target, probe, roots);
        return { ...base, ...extra, ...isProject, pickable: s.pickable, ...(s.pickWhy ? { pickWhy: s.pickWhy } : {}) };
      }, late);
      if (entries.ranOut) partial = true;

      // capped: reading stopped at maxRead entries, so `total` counts only the folders found before that point.
      return {
        path: real, parent: real === '/' ? null : path.dirname(real), home, entries: entries.out, total,
        truncated: capped || total > shown.length, capped, partial, here: startable(real, probe, roots),
      };
    });

    /** The browser's Quick access: home, the data drive, the whole computer, and recent folders. */
    app.get('/api/folders/places', async () => {
      const quick = [{ label: 'Home', path: home }];
      const dataRoot = profile().dataRoot;
      try { if (dataRoot && fs.statSync(dataRoot).isDirectory()) quick.push({ label: dataRoot, path: dataRoot }); } catch { /* no data drive */ }
      quick.push({ label: 'This computer', path: '/' });
      return { home, quick, recent: recentInfo() };
    });

    /** Recent folders (newest first) that still exist: New session's Folder box. */
    app.get('/api/folders/recent', async () => recentInfo());
  };
}

export default folderRoutes();
