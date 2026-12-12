import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../../lib/api';
import { useApp } from '../../../store/app';
import { parseDiagram, applyEdit, diffDiagrams, merge3 } from './model';
import type { Diagram, EditOp, EditResult, Highlights, Layout } from './model/types';
import { readDiagram, writeDiagram, createDiagram, listDiagrams, freeName, DIAGRAM_NAME_MAX } from './api';
import { loadPending, savePending, clearPending, loadMarks, saveMarks, clearMarks, loadSeen, saveSeen } from './persist';
import { combineHighlights, EMPTY_LAYOUT, isEmpty, pruneLayout, sameLayout } from './highlights';

/**
 * One open diagram: what is shown, what is on disk, undo and redo, the
 * autosave, outside changes (Claude, git, an editor, another window) with their highlights, and the pending edit kept in
 * the browser so a restart or reload loses nothing.
 *
 * The text is the truth. `doc` is what the window shows; `disk` is the version last read or written (the base of a
 * save's `baseHash` and of a merge). An edit changes `doc`, goes into the browser's pending copy at once and is saved
 * 600 ms after the last change. A save the disk refuses (409: it changed meanwhile) and a change the file watcher reports
 * take the same path: no unsaved edits = show the new version, highlighted; unsaved edits = a three-way merge, and when
 * the two clash, the user's version is kept as a diagram of its own. Nothing ever asks, and nothing overwrites a version
 * nobody has seen: `disk` moves to the new version only once the user's text is safe, and the undo steps end at an outside
 * change, because going back past it would write over it.
 */

export interface Doc { text: string; layout: Layout }
export type SaveState = { kind: 'loading' } | { kind: 'saved' } | { kind: 'saving' } | { kind: 'unsaved' } | { kind: 'error'; message: string };
/** A note under the toolbar: what just happened that the user should know (a merge, a copy kept, an edit refused). */
export interface DocNote { text: string; openName?: string; tone: 'info' | 'warning' | 'error' }

export const SAVE_DELAY_MS = 600;
export const SAVE_RETRY_MS = 5000;
export const TYPING_PAUSE_MS = 800;
export const MAX_UNDO = 200;
const MY_EDITS = ' my edits';

/**
 * A textarea hands back LF line ends. Lines before and after the change keep the ends they had, or one key would change
 * every line of a CRLF or mixed file; the lines typed take the end of the line they replace.
 */
export function keepLineEnds(typed: string, was: string): string {
  if (!was.includes('\r')) return typed;
  const strip = (l: string) => (l.endsWith('\r') ? l.slice(0, -1) : l);
  const old = was.split('\n'), next = typed.split('\n');
  let head = 0;
  while (head < old.length && head < next.length && strip(old[head]) === next[head]) head++;
  let tail = 0;
  while (tail < old.length - head && tail < next.length - head && strip(old[old.length - 1 - tail]) === next[next.length - 1 - tail]) tail++;
  const near = old[Math.min(head, old.length - 2)] ?? '';
  const end = near.endsWith('\r') ? '\r' : '';
  const middle = next.slice(head, next.length - tail).map((l, i, all) => (i === all.length - 1 && tail === 0 ? l : l + end));
  const kept = old.slice(0, head);
  // The line that was last isn't any more (Enter at the very end), or is again (the last line end deleted).
  if (kept.length && head === old.length && middle.length) kept[head - 1] = strip(kept[head - 1]) + end;
  if (kept.length && !middle.length && tail === 0) kept[head - 1] = strip(kept[head - 1]);
  return [...kept, ...middle, ...old.slice(old.length - tail)].join('\n');
}

export function useDiagramDoc(project: string, name: string) {
  const [doc, setDocState] = useState<Doc | null>(null);
  const [save, setSave] = useState<SaveState>({ kind: 'loading' });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [highlights, setHighlights] = useState<Highlights | null>(null);
  const [note, setNote] = useState<DocNote | null>(null);
  const [undoDepth, setUndoDepth] = useState({ past: 0, future: 0 });

  const docRef = useRef<Doc | null>(null);
  const disk = useRef<{ text: string; hash: string; layout: Layout } | null>(null);
  const past = useRef<Doc[]>([]);
  const future = useRef<Doc[]>([]);
  const typingBase = useRef<Doc | null>(null);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef<Promise<boolean> | null>(null);
  const live = useRef(true);
  const hlRef = useRef<Highlights | null>(null);
  /** Saves wait while the user's version is being copied aside. */
  const blocked = useRef(false);
  /** The user's clashing version couldn't be copied: nothing may be saved over the disk until a later try works. */
  const copyFailed = useRef(false);
  /** A pending edit from before a reload couldn't be kept: it stays in the browser, untouched, until the next open. */
  const heldPending = useRef(false);
  /** Changes made in one go (a delete of boxes and arrows, a new box and its place) are one undo step. */
  const burst = useRef(false);
  /** The file was removed on disk: the next save puts it back, text and all. */
  const fileGone = useRef(false);
  const savesDone = useRef(0);
  /** A file event came before the first read finished: read again once it has. */
  const missed = useRef(false);
  const checking = useRef(false);
  const checkAgain = useRef(false);

  const fileKey = `${project}:docs/diagrams/${name}.mmd`;
  const version = useApp((a) => a.fileVersions[fileKey] ?? 0);
  const connected = useApp((a) => a.connected);

  const syncDepth = () => setUndoDepth({ past: past.current.length, future: future.current.length });
  const setDoc = (d: Doc) => { docRef.current = d; setDocState(d); };
  const setMarks = (h: Highlights | null, hash: string) => {
    hlRef.current = isEmpty(h) ? null : h;
    setHighlights(hlRef.current);
    if (hlRef.current) saveMarks(project, name, { highlights: hlRef.current, hash }); else clearMarks(project, name);
  };
  /** The disk holds this version, and the user has seen it: what a later open compares the file with. */
  const noteDisk = (text: string, hash: string, layout: Layout) => {
    disk.current = { text, hash, layout };
    saveSeen(project, name, { text, hash });
  };
  const dirty = () => {
    const d = docRef.current, k = disk.current;
    return !!d && !!k && (d.text !== k.text || !sameLayout(d.layout, k.layout));
  };
  const stopTimer = () => { if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; } };
  const dropHistory = () => { past.current = []; future.current = []; typingBase.current = null; syncDepth(); };

  // ---- saving ----
  const doSave = useCallback(async (): Promise<boolean> => {
    while (saving.current) { await saving.current; }
    if (blocked.current) return false;
    const d = docRef.current, k = disk.current;
    if (!d || !k) return true;
    const textChanged = d.text !== k.text || fileGone.current, layoutChanged = !sameLayout(d.layout, k.layout);
    if (!textChanged && !layoutChanged) { if (!heldPending.current) clearPending(project, name); setSave({ kind: 'saved' }); return true; }
    setSave({ kind: 'saving' });
    const run = (async () => {
      try {
        const layout = pruneLayout(d.layout, parseDiagram(d.text), hlRef.current);
        const r = await writeDiagram({ project, name, ...(textChanged ? { text: d.text, baseHash: k.hash } : {}), ...(layoutChanged ? { layout } : {}) });
        if ('conflict' in r) {
          await outsideRef.current(r.conflict.text, r.conflict.hash);
          if (copyFailed.current) setSave({ kind: 'error', message: 'your version could not be kept beside the new one' });
          else if (dirty()) { setSave({ kind: 'unsaved' }); schedule(); }
          else setSave({ kind: 'saved' });
          return false;
        }
        fileGone.current = false;
        savesDone.current += 1;
        const now = disk.current ?? k;
        if (textChanged) { noteDisk(d.text, r.hash, layoutChanged ? d.layout : now.layout); if (hlRef.current) saveMarks(project, name, { highlights: hlRef.current, hash: r.hash }); }
        else disk.current = { ...now, layout: d.layout };
        if (docRef.current === d) { if (!heldPending.current) clearPending(project, name); setSave({ kind: 'saved' }); }
        else {
          // Edited while this save was on its way: the kept copy now builds on what was just written.
          const cur = docRef.current;
          if (cur && !heldPending.current) savePending(project, name, { text: cur.text, layout: cur.layout, baseHash: disk.current!.hash, at: Date.now() });
          setSave({ kind: 'unsaved' });
          schedule();
        }
        return true;
      } catch (e) {
        // Only the positions were sent, and the file has gone: the promised "next change saves it again" takes the text too.
        if (!textChanged && e instanceof ApiError && e.status === 404) { fileGone.current = true; setSave({ kind: 'unsaved' }); schedule(); return false; }
        setSave({ kind: 'error', message: (e as Error).message });
        // The pending copy keeps the edit safe; the save tries again by itself (a restart of CodeWorks passes).
        if (live.current) { stopTimer(); saveTimer.current = setTimeout(() => { saveTimer.current = null; if (live.current) void doSave(); }, SAVE_RETRY_MS); }
        return false;
      }
    })();
    saving.current = run;
    try { return await run; } finally { if (saving.current === run) saving.current = null; }
  }, [project, name]);

  const schedule = () => {
    stopTimer();
    saveTimer.current = setTimeout(() => { saveTimer.current = null; if (live.current) void doSave(); }, SAVE_DELAY_MS);
  };

  /** A new version of what is shown: kept in the browser at once, saved soon. `history` false: no undo step of its own. */
  const change = (next: Doc, history = true) => {
    const cur = docRef.current;
    if (!cur) return;
    if (history) {
      past.current.push(cur);
      if (past.current.length > MAX_UNDO) past.current.shift();
      future.current = [];
      syncDepth();
    }
    setDoc(next);
    if (disk.current && !heldPending.current) savePending(project, name, { text: next.text, layout: next.layout, baseHash: disk.current.hash, at: Date.now() });
    setSave({ kind: 'unsaved' });
    schedule();
  };
  /** One user action: every change of the same moment shares one undo step. */
  const step = (next: Doc) => {
    change(next, !burst.current);
    if (!burst.current) { burst.current = true; setTimeout(() => { burst.current = false; }, 0); }
  };

  // ---- outside changes ----
  /** The disk now holds `theirs` (a watcher event, or a save the disk refused). */
  const outside = async (theirs: string, theirsHash: string) => {
    const d = docRef.current, k = disk.current;
    if (!d || !k) return;
    copyFailed.current = false;
    if (theirsHash === k.hash) return;
    if (theirs === d.text) {
      // The disk caught up with what is shown (another window saved the same text).
      noteDisk(theirs, theirsHash, k.layout);
      if (!dirty()) { stopTimer(); if (!heldPending.current) clearPending(project, name); setSave({ kind: 'saved' }); }
      return;
    }
    const base = k.text;
    const theirsDiagram = parseDiagram(theirs);
    const marks = diffDiagrams(parseDiagram(base), base, theirsDiagram, theirs);
    const hl = combineHighlights(hlRef.current, marks, theirsDiagram);
    if (d.text === base) {
      // Nothing unsaved in the text: show theirs. Positions the user moved but hadn't saved yet are kept.
      dropHistory();
      noteDisk(theirs, theirsHash, k.layout);
      change({ text: theirs, layout: d.layout }, false);
      if (sameLayout(d.layout, k.layout)) { stopTimer(); if (!heldPending.current) clearPending(project, name); setSave({ kind: 'saved' }); }
      setMarks(hl, theirsHash);
      return;
    }
    const m = merge3(base, d.text, theirs);
    if (m.clean) {
      dropHistory();
      noteDisk(theirs, theirsHash, k.layout);
      change({ text: m.text, layout: d.layout }, false);
      setMarks(hl, theirsHash);
      setNote({ tone: 'info', text: 'This diagram changed on disk while you had unsaved edits. Your edits and the new changes were combined.' });
      return;
    }
    // They clash: keep the user's version as a diagram of its own first; only then does the disk's version take over.
    stopTimer();
    blocked.current = true;
    let copy: string | null;
    try {
      copy = await keepCopy(d);
      // Whatever was typed or moved meanwhile joins the copy, until nothing is left to add. If it can't, the copy isn't the
      // user's version: treated as no copy. The disk's version takes over in the same moment the last pass ends.
      for (let sent = d; copy;) {
        const latest = docRef.current;
        if (!latest || (latest.text === sent.text && sameLayout(latest.layout, sent.layout))) break;
        try { await writeDiagram({ project, name: copy, text: latest.text, layout: latest.layout }); sent = latest; } catch (e) {
          copy = null;
          setNote({ tone: 'error', text: `This diagram changed on disk while you had unsaved edits, and your latest edits couldn't be kept as a copy (${(e as Error).message}). Nothing was overwritten: your version stays on screen, not saved, and CodeWorks tries again when you change something.` });
        }
      }
    } finally { blocked.current = false; }
    if (!copy) {
      copyFailed.current = true;
      setSave({ kind: 'error', message: 'your version could not be kept beside the new one' });
      return;
    }
    dropHistory();
    noteDisk(theirs, theirsHash, k.layout);
    change({ text: theirs, layout: docRef.current?.layout ?? d.layout }, false);
    setMarks(hl, theirsHash);
    setNote({ tone: 'warning', openName: copy, text: `Your unsaved edits clashed with a change on disk. Both are kept: the new version is here, yours is in "${copy}".` });
  };

  /** The user's version saved as a new diagram "<name> my edits" (2, 3 ...); null (and a note) when that failed. */
  const keepCopy = async (ours: Doc): Promise<string | null> => {
    try {
      const names = (await listDiagrams(project)).map((x) => x.name);
      const room = DIAGRAM_NAME_MAX - MY_EDITS.length - 3; // " 99" from freeName
      const copy = freeName(names, `${name.slice(0, room).trimEnd()}${MY_EDITS}`);
      await createDiagram({ project, name: copy, text: ours.text });
      if (Object.keys(ours.layout.nodes).length) await writeDiagram({ project, name: copy, layout: ours.layout });
      return copy;
    } catch (e) {
      setNote({ tone: 'error', text: `This diagram changed on disk while you had unsaved edits, and your edits couldn't be kept as a copy (${(e as Error).message}). Nothing was overwritten: your version stays on screen, not saved, and CodeWorks tries again when you change something. The Text tab has your text if you want to copy it.` });
      return null;
    }
  };
  const outsideRef = useRef(outside);
  outsideRef.current = outside;
  const keepCopyRef = useRef(keepCopy);
  keepCopyRef.current = keepCopy;

  /** Read the file again and take in any change. One at a time, after any save on its way, so neither sees half of the other. */
  const recheck = useCallback(async () => {
    if (checking.current) { checkAgain.current = true; return; }
    checking.current = true;
    try {
      do {
        checkAgain.current = false;
        while (saving.current) { await saving.current; }
        if (!disk.current) { missed.current = true; return; }
        try {
          const before = savesDone.current;
          const r = await readDiagram(project, name);
          if (saving.current || savesDone.current !== before) checkAgain.current = true; // a save overtook this read: it may be older
          else if (live.current && disk.current) {
            // 7: the file is there again.
            if (fileGone.current) { fileGone.current = false; setNote((n) => (n?.text.includes('removed on disk') ? null : n)); }
            if (r.hash !== disk.current.hash) await outsideRef.current(r.text, r.hash);
          }
        } catch (e) {
          if (live.current && e instanceof ApiError && e.status === 404) fileGone.current = true;
          if (live.current && e instanceof ApiError && e.status === 404) setNote({ tone: 'warning', text: "This diagram's file was removed on disk. What you see is still here: your next change saves it again." });
        }
      } while (checkAgain.current && live.current);
    } finally { checking.current = false; }
  }, [project, name]);

  const recheckRef = useRef(recheck);
  recheckRef.current = recheck;

  // ---- first load ----
  useEffect(() => {
    live.current = true;
    let gone = false;
    setSave({ kind: 'loading' });
    readDiagram(project, name).then(async (r) => {
      if (gone) return;
      const layout = r.layout ?? EMPTY_LAYOUT;
      const pendingNow = loadPending(project, name);
      // The file holds just what this browser was saving when it reloaded: its own edit, not a change from outside.
      const seenBefore = pendingNow?.text === r.text ? null : loadSeen(project, name);
      const marks = loadMarks(project, name);
      noteDisk(r.text, r.hash, layout);
      setDoc({ text: r.text, layout });
      past.current = []; future.current = []; syncDepth();
      if (seenBefore && seenBefore.hash !== r.hash) {
        // Changed while this diagram wasn't open (Claude drew it while the list or another diagram was showing).
        const now = parseDiagram(r.text);
        setMarks(combineHighlights(marks?.highlights ?? null, diffDiagrams(parseDiagram(seenBefore.text), seenBefore.text, now, r.text), now), r.hash);
      } else if (marks && marks.hash === r.hash) { hlRef.current = marks.highlights; setHighlights(marks.highlights); }
      setSave({ kind: 'saved' });
      const pending = loadPending(project, name);
      if (pending && (pending.text !== r.text || !sameLayout(pending.layout ?? EMPTY_LAYOUT, layout))) {
        if (pending.baseHash === r.hash || pending.text === r.text) {
          // An edit from before a reload or restart that never reached the disk: carry on with it.
          change({ text: pending.text, layout: pending.layout ?? layout }, false);
          setNote({ tone: 'info', text: 'Your last edits from before CodeWorks reloaded were brought back and saved.' });
        } else {
          // The disk moved on since (its base is gone, so no merge): keep the pending edit as a diagram of its own.
          const copy = await keepCopyRef.current({ text: pending.text, layout: pending.layout ?? layout });
          if (copy) {
            clearPending(project, name);
            if (!gone) setNote({ tone: 'warning', openName: copy, text: `Edits you made before CodeWorks reloaded hadn't been saved, and the file has changed since. Both are kept: the file's version is here, your edits are in "${copy}".` });
          } else {
            heldPending.current = true;
            if (!gone) setNote({ tone: 'warning', text: "Edits you made before CodeWorks reloaded hadn't been saved, the file has changed since, and they couldn't be kept as a copy just now. They stay safe in this browser, and CodeWorks tries again the next time you open this diagram. The file's version is shown here." });
          }
        }
      } else if (pending) clearPending(project, name);
      if (missed.current && !gone) { missed.current = false; void recheckRef.current(); }
    }).catch((e: Error) => { if (!gone) { setLoadError(e.message); setSave({ kind: 'error', message: e.message }); } });
    return () => {
      gone = true;
      live.current = false;
      if (saveTimer.current) { stopTimer(); void doSave(); }
      if (typingTimer.current) clearTimeout(typingTimer.current);
    };
  }, [project, name]);

  // ---- the file watcher, and coming back after CodeWorks restarted (what happened meanwhile sent no message) ----
  const seenVersion = useRef(version);
  useEffect(() => {
    if (version === seenVersion.current) return;
    seenVersion.current = version;
    void recheck();
  }, [version, recheck]);
  const wasConnected = useRef(connected);
  useEffect(() => {
    const back = connected && !wasConnected.current;
    wasConnected.current = connected;
    if (!back || !disk.current) return;
    void (async () => { if (dirty()) await doSave(); await recheck(); })();
  }, [connected, recheck, doSave]);

  // ---- what the window calls ----
  const diagram: Diagram | null = useMemo(() => (doc ? parseDiagram(doc.text) : null), [doc]);

  const edit = useCallback((op: EditOp): EditResult | undefined => {
    const d = docRef.current;
    if (!d) return undefined;
    try {
      const r = applyEdit(d.text, op);
      // A table renamed in a database layout changes its id (setLabel's newId): its place goes with it, as one undo step.
      let layout = d.layout;
      if (op.op === 'setLabel' && r.newId && r.newId !== op.id && layout.nodes[op.id]) {
        const { [op.id]: place, ...rest } = layout.nodes;
        layout = { version: 1, nodes: { ...rest, [r.newId]: place } };
      }
      if (r.text !== d.text) step({ text: r.text, layout });
      return r;
    } catch (e) {
      setNote({ tone: 'error', text: (e as Error).message });
      return undefined;
    }
  }, [project, name]);

  const move = useCallback((positions: Record<string, { x: number; y: number }>, final: boolean) => {
    const d = docRef.current;
    if (!d) return;
    const next = { text: d.text, layout: { version: 1 as const, nodes: { ...d.layout.nodes, ...positions } } };
    if (final) step(next);
    else setDoc(next);
  }, [project, name]);

  /** The Text tab: every key shows at once; an undo step is made per pause in typing. */
  const type = useCallback((typed: string) => {
    const d = docRef.current;
    if (!d) return;
    const text = keepLineEnds(typed, d.text);
    if (text === d.text) return;
    if (!typingBase.current) typingBase.current = d;
    if (typingTimer.current) clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => { typingTimer.current = null; typingBase.current = null; }, TYPING_PAUSE_MS);
    if (typingBase.current === d) {
      past.current.push(d);
      if (past.current.length > MAX_UNDO) past.current.shift();
      future.current = [];
      syncDepth();
    }
    change({ text, layout: d.layout }, false);
  }, [project, name]);

  const undo = useCallback(() => {
    const d = docRef.current, prev = past.current.pop();
    if (!d || !prev) return;
    typingBase.current = null;
    future.current.push(d);
    syncDepth();
    change(prev, false);
  }, [project, name]);

  const redo = useCallback(() => {
    const d = docRef.current, next = future.current.pop();
    if (!d || !next) return;
    past.current.push(d);
    syncDepth();
    change(next, false);
  }, [project, name]);

  /** Save now (Build from this diagram saves first). False: it couldn't be saved as it is (a clash, an error). */
  const flush = useCallback(async () => {
    stopTimer();
    if (!dirty() && !fileGone.current) return true;
    return doSave();
  }, [doSave]);

  const seen = useCallback(() => {
    setMarks(null, '');
    const d = docRef.current;
    if (d) {
      const pruned = pruneLayout(d.layout, parseDiagram(d.text), null);
      if (!sameLayout(pruned, d.layout)) change({ text: d.text, layout: pruned }, false);
    }
  }, [project, name]);

  return {
    doc, diagram, save, loadError, highlights, note, clearNote: () => setNote(null),
    canUndo: undoDepth.past > 0, canRedo: undoDepth.future > 0,
    edit, move, type, undo, redo, flush, seen,
  };
}
