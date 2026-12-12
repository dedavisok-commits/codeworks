import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import {
  Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Input, List, ListItem, MessageBar, MessageBarBody,
  Spinner, Switch, Text, Tree, TreeItem, TreeItemLayout, makeStyles, mergeClasses, tokens,
} from '@fluentui/react-components';
import {
  ArrowClockwise20Regular, ArrowLeft20Regular, ArrowUp20Regular, Briefcase20Regular, Desktop20Regular, Folder20Filled, FolderLink20Regular,
  FolderProhibited20Regular, History20Regular, Home20Regular, HardDrive20Regular, LockClosed16Regular, Star20Regular,
} from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import type { FolderEntry, FolderListing, FolderPlaces } from '../../lib/types';
import { ancestorsOf, folderKind, kindLabel, listUrl, notAllShown, pickBlock, readHidden, rowBlock, typedPath, writeHidden } from './folderBrowser';

/**
 * Choose a folder: an Explorer-style window over the whole computer, opened from New session's Browse….
 * Address bar on top, Quick access and the folder tree on the left, the open folder's subfolders on the right. Folders
 * only, one level per request. The server decides what is locked (folders that hold logins or keys, other users'
 * folders, backups, CodeWorks' and Claude's own data) and what can be picked; locked folders show with a lock and the
 * reason, and can't be opened or picked. Rendered inside New session's dialog, so it is a nested dialog: Esc closes
 * only this one.
 */

const useStyles = makeStyles({
  body: { height: '100%', maxHeight: '100%', gridTemplateRows: 'auto minmax(0, 1fr) auto' },
  content: { display: 'grid', gridTemplateRows: 'auto minmax(0, 1fr) auto', gap: '10px', overflow: 'hidden', minHeight: 0 },
  bar: { display: 'grid', gridTemplateColumns: 'auto auto auto minmax(0, 1fr) auto', gap: '6px', alignItems: 'center' },
  barError: { gridColumn: '4 / 6', color: tokens.colorPaletteRedForeground1 },
  panes: {
    display: 'grid', gridTemplateColumns: '340px minmax(0, 1fr)', minHeight: 0, border: `1px solid ${tokens.colorNeutralStroke2}`,
    borderRadius: tokens.borderRadiusMedium, overflow: 'hidden',
  },
  left: { overflowY: 'auto', minHeight: 0, padding: '6px 4px', background: tokens.colorNeutralBackground2, borderRight: `1px solid ${tokens.colorNeutralStroke2}` },
  right: { overflowY: 'auto', minHeight: 0, padding: '8px 10px', display: 'grid', alignContent: 'start', gap: '6px' },
  head: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 },
  list: { display: 'grid', gap: '1px', margin: 0, padding: 0 },
  row: {
    display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr) auto', alignItems: 'center', gap: '8px', padding: '5px 8px', borderRadius: tokens.borderRadiusMedium,
    cursor: 'default', userSelect: 'none', ':hover': { background: tokens.colorSubtleBackgroundHover },
  },
  rowSel: { background: tokens.colorSubtleBackgroundSelected, ':hover': { background: tokens.colorSubtleBackgroundSelected } },
  rowBlocked: { color: tokens.colorNeutralForeground3 },
  name: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  notes: { display: 'flex', gap: '8px', alignItems: 'center', justifyContent: 'flex-end', minWidth: 0, color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  lock: { display: 'inline-flex', gap: '4px', alignItems: 'center', color: tokens.colorPaletteMarigoldForeground2 },
  folder: { color: tokens.colorPaletteMarigoldForeground1 },
  treeSel: { background: tokens.colorSubtleBackgroundSelected },
  muted: { color: tokens.colorNeutralForeground3 },
  foot: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', minWidth: 0 },
  path: { fontFamily: tokens.fontFamilyMonospace, overflowWrap: 'anywhere' },
  why: { color: tokens.colorPaletteRedForeground1 },
});

type TreeData = FolderListing | { error: string };
/** How a navigation ended: the folder opened, it couldn't be opened, or a newer navigation took its place. */
type Went = 'ok' | 'failed' | 'stale';
/** Keys that move the focus along the subfolder list; the selection follows them, as in Explorer. */
const LIST_KEYS = ['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'];

/** The home folder shown as "~", as in the owner's terminal. */
const tilde = (p: string, home: string) => (home && home !== '/' && (p === home || p.startsWith(home + '/')) ? `~${p.slice(home.length)}` : p);

export default function FolderBrowserDialog({ start, onPick, onClose }: { start?: string; onPick(path: string): void; onClose(): void }) {
  const s = useStyles();
  const projects = useApp((a) => a.projects);
  const [hidden, setHidden] = useState(readHidden);
  const hiddenRef = useRef(hidden);
  const [places, setPlaces] = useState<FolderPlaces | null>(null);
  /** The open folder's listing (the right pane). */
  const [listing, setListing] = useState<FolderListing | null>(null);
  const cur = useRef<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [typed, setTyped] = useState('');
  const [pathError, setPathError] = useState('');
  const [back, setBack] = useState<string[]>([]);
  /** A subfolder clicked in the right pane; "Use this folder" takes it, or the open folder when none is. */
  const [sel, setSel] = useState<string | null>(null);
  const [openItems, setOpenItems] = useState<Set<string>>(() => new Set(['quick:', '/']));
  /** Listings for the tree's branches, by path (for the current Show hidden setting). */
  const [tree, setTree] = useState<Record<string, TreeData>>({});
  const asked = useRef(new Set<string>());
  const gen = useRef(0); // bumped by Refresh and Show hidden: answers to older requests are dropped
  const seq = useRef(0); // the latest navigation; an older one finishing later doesn't win
  const busy = useRef(false); // a navigation is waiting for its answer
  const edits = useRef(0); // changes typed in the address box: a folder that lands doesn't overwrite what was typed after it was asked for

  /** List a tree branch once (expanding it, or showing the way to the open folder). */
  const fetchTree = useCallback((p: string) => {
    if (asked.current.has(p)) return;
    asked.current.add(p);
    const g = gen.current;
    api<FolderListing>(listUrl(p, hiddenRef.current)).then(
      (r) => { if (gen.current === g) setTree((t) => ({ ...t, [p]: r })); },
      (e: unknown) => { if (gen.current === g) setTree((t) => ({ ...t, [p]: { error: (e as Error).message || "Couldn't open this folder." } })); },
    );
  }, []);

  /** Open a folder in the right pane. `typed`: the address box asked, so a refusal is shown under it. */
  const go = useCallback(async (path: string | null, how: { push?: boolean; typed?: boolean } = {}): Promise<Went> => {
    const my = ++seq.current;
    const ed = edits.current;
    busy.current = true;
    setLoading(true); setError('');
    if (!how.typed) setPathError('');
    try {
      let g = gen.current;
      let r = await api<FolderListing>(listUrl(path, hiddenRef.current));
      // Refresh or Show hidden folders while this folder was opening: ask for the same folder again, with the new setting.
      while (my === seq.current && g !== gen.current) { g = gen.current; r = await api<FolderListing>(listUrl(path, hiddenRef.current)); }
      if (my !== seq.current) return 'stale';
      const prev = cur.current;
      if (how.push !== false && prev && prev !== r.path) setBack((b) => [...b, prev].slice(-100));
      cur.current = r.path;
      setListing(r); setSel(null); setPathError(''); setError('');
      if (edits.current === ed) setTyped(r.path); // not over what was typed while it was opening
      setTree((t) => ({ ...t, [r.path]: r }));
      asked.current.add(r.path);
      // The tree opens the way down to the open folder.
      const above = ancestorsOf(r.path).slice(0, -1);
      setOpenItems((o) => new Set([...o, ...above]));
      above.forEach(fetchTree);
      return 'ok';
    } catch (e) {
      if (my !== seq.current) return 'stale';
      const msg = (e as Error).message || "Couldn't open that folder.";
      if (how.typed) setPathError(msg); else setError(msg);
      return 'failed';
    } finally {
      if (my === seq.current) { setLoading(false); busy.current = false; }
    }
  }, [fetchTree]);
  /**
   * Open where the New session box is. A folder that can't be opened any more starts at home instead, but only when
   * it really failed: a folder the owner went to while it was still loading stays.
   */
  const openStart = useCallback(async () => {
    if ((await go(start ?? null, { push: false })) === 'failed' && start) await go(null, { push: false });
  }, [go, start]);

  const loadPlaces = useCallback(() => { api<FolderPlaces>('/api/folders/places').then(setPlaces).catch(() => undefined); }, []);
  // Once, when the window opens: start where the New session box is, and read Quick access and the top of the computer.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void openStart();
    loadPlaces();
    fetchTree('/');
  }, [openStart, loadPlaces, fetchTree]);

  /** Read everything again (the open folder, the open branches, Quick access). */
  const reload = () => {
    gen.current++; asked.current.clear(); setTree({});
    // A folder still opening asks for itself again (go). Otherwise the open folder is read again, or the start folder
    // when none could be opened yet.
    const again = busy.current ? null : cur.current;
    if (!busy.current) void (cur.current ? go(cur.current, { push: false }) : openStart());
    for (const v of openItems) if (v.startsWith('/') && v !== again) fetchTree(v);
    loadPlaces();
  };
  const toggleHidden = (on: boolean) => { setHidden(on); hiddenRef.current = on; writeHidden(on); reload(); };
  const goBack = () => {
    const prev = back[back.length - 1];
    if (!prev) return;
    setBack((b) => b.slice(0, -1));
    void go(prev, { push: false });
  };
  const goTyped = () => {
    const t = typedPath(typed, places?.home ?? listing?.home ?? '');
    if ('error' in t) { setPathError(t.error); return; }
    void go(t.path, { typed: true });
  };
  /** A subfolder opened (double-click, Enter): a link opens where it really is; a locked one only shows why. */
  const openEntry = (e: FolderEntry) => {
    if (rowBlock(e)) { setSel(e.path); return; }
    void go(e.link ?? e.path);
  };
  /**
   * The arrow keys (and Home, End, Page up, Page down) select the row they move to, as in Explorer. Only those keys:
   * a Tab passing through the list, or a click, doesn't move the selection by focusing a row.
   */
  const followKeys = (ev: React.KeyboardEvent) => {
    if (!LIST_KEYS.includes(ev.key)) return;
    const p = (ev.target as HTMLElement).closest?.('[data-testid="fb-row"]')?.getAttribute('data-path');
    if (p) setSel(p);
  };

  const home = places?.home ?? listing?.home ?? '';
  const selEntry = sel ? listing?.entries.find((x) => x.path === sel) ?? null : null;
  // A link is picked as the folder it points to: that is where the session will run.
  const target = selEntry ? selEntry.link ?? selEntry.path : listing?.path ?? '';
  const why = selEntry ? pickBlock(selEntry) : listing && !listing.here.pickable ? listing.here.pickWhy || "A session can't be started in this folder." : null;
  /** Not every subfolder is shown (a big folder, or one slow to read): says so, and how to reach the others. */
  const cut = listing ? notAllShown(listing) : null;
  const kind = !target ? '' : kindLabel(folderKind(projects, target), selEntry
    ? (selEntry.project ? `Project ${selEntry.project}` : undefined)
    : listing?.here.kind === 'project' ? `In project ${listing.here.project ?? ''}`.trim() : undefined);

  const folderIcon = (e: FolderEntry) => (rowBlock(e) ? <FolderProhibited20Regular /> : e.link ? <FolderLink20Regular /> : <Folder20Filled className={s.folder} />);

  /** One folder in the tree; its subfolders show when it is opened (listed then, one level at a time). */
  const node = (e: FolderEntry): ReactElement => {
    const blocked = rowBlock(e);
    const t = tree[e.path];
    const failed = !!t && 'error' in t;
    // Locked folders and links never expand (a link opens where it points); an empty folder has nothing to expand.
    const leaf = !!blocked || !!e.link || failed || (!!t && !failed && t.entries.length === 0);
    return (
      <TreeItem key={e.path} itemType={leaf ? 'leaf' : 'branch'} value={e.path} data-path={e.path} aria-selected={e.path === listing?.path}
        aria-disabled={blocked ? true : undefined} title={blocked ?? (e.link ? `A link to ${e.link}` : failed ? (t as { error: string }).error : e.path)}
        onClick={(ev) => { ev.preventDefault(); if (!blocked) void go(e.link ?? e.path); }}>
        <TreeItemLayout className={e.path === listing?.path ? s.treeSel : undefined} iconBefore={folderIcon(e)} aside={blocked ? <LockClosed16Regular /> : undefined}>
          {e.name}
        </TreeItemLayout>
        {!leaf && openItems.has(e.path) && <Tree>{branch(e.path)}</Tree>}
      </TreeItem>
    );
  };
  const branch = (p: string): ReactElement | ReactElement[] => {
    const t = tree[p];
    if (!t) return <TreeItem itemType="leaf" value={`${p}#loading`} onClick={(ev) => ev.preventDefault()}><TreeItemLayout iconBefore={<Spinner size="extra-tiny" />}>Reading…</TreeItemLayout></TreeItem>;
    if ('error' in t) return <TreeItem itemType="leaf" value={`${p}#error`} onClick={(ev) => ev.preventDefault()}><TreeItemLayout className={s.muted}>{t.error}</TreeItemLayout></TreeItem>;
    // The way down to the open folder stays in the tree when this listing left that folder out (a hidden folder while
    // Show hidden folders is off, or one past a big folder's first 2,000): only that one folder is added.
    const open = listing?.path ?? '';
    const next = open !== p && open.startsWith(p === '/' ? '/' : `${p}/`) ? ancestorsOf(open)[ancestorsOf(p).length] : undefined;
    if (!next || t.entries.some((e) => e.path === next)) return t.entries.map(node);
    const name = next.slice(next.lastIndexOf('/') + 1);
    return [node({ name, path: next, hidden: name.startsWith('.'), pickable: true }), ...t.entries.map(node)];
  };
  const quick = (value: string, label: string, path: string, icon: ReactElement) => (
    <TreeItem key={value} itemType="leaf" value={value} data-testid="fb-quick-item" data-path={path} title={path} onClick={(ev) => { ev.preventDefault(); void go(path); }}>
      <TreeItemLayout iconBefore={icon}>{label}</TreeItemLayout>
    </TreeItem>
  );
  const recent = places?.recent ?? [];
  const shortcuts = (places?.quick ?? (home ? [{ label: 'Home', path: home }] : [])).filter((q) => q.path !== '/');

  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      {/* Sized by the zoomed screen ("vw" and "dvh" ignore the page zoom): only the two panes scroll. */}
      <DialogSurface data-testid="folder-browser" aria-label="Choose a folder"
        style={{ width: 'min(1700px, calc(92vw / var(--cw-scale, 1)))', maxWidth: 'none', height: 'calc(84dvh / var(--cw-scale, 1))', boxSizing: 'border-box' }}>
        <DialogBody className={s.body}>
          <DialogTitle>Choose a folder</DialogTitle>
          <DialogContent className={s.content}>
            <div className={s.bar}>
              <Button appearance="subtle" icon={<ArrowLeft20Regular />} aria-label="Back" title="Back" data-testid="fb-back" disabled={!back.length} onClick={goBack} />
              <Button appearance="subtle" icon={<ArrowUp20Regular />} aria-label="Up one folder" title="Up one folder" data-testid="fb-up" disabled={!listing?.parent} onClick={() => listing?.parent && void go(listing.parent)} />
              <Button appearance="subtle" icon={<ArrowClockwise20Regular />} aria-label="Refresh" title="Read the folders again" data-testid="fb-refresh" onClick={reload} />
              <Input value={typed} onChange={(_, d) => { edits.current++; setTyped(d.value); setPathError(''); }} aria-label="Folder path" data-testid="fb-path" aria-invalid={pathError ? true : undefined}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); goTyped(); } }} placeholder="Type a folder path and press Enter" style={{ minWidth: 0 }}
                contentBefore={<HardDrive20Regular />} />
              <Switch checked={hidden} onChange={(_, d) => toggleHidden(d.checked)} label="Show hidden folders" data-testid="fb-hidden" />
              {pathError && <Text size={200} role="alert" className={s.barError} data-testid="fb-path-error">{pathError}</Text>}
            </div>
            <div className={s.panes}>
              <div className={s.left}>
                <Tree aria-label="Folders" data-testid="fb-tree" openItems={openItems}
                  onOpenChange={(_, d) => {
                    setOpenItems(new Set([...d.openItems].map(String)));
                    const v = String(d.value);
                    if (d.open && v.startsWith('/')) fetchTree(v);
                  }}>
                  <TreeItem itemType="branch" value="quick:" data-testid="fb-quick">
                    <TreeItemLayout iconBefore={<Star20Regular />}>Quick access</TreeItemLayout>
                    <Tree>
                      {shortcuts.map((q) => quick(`quick:${q.path}`, q.label, q.path, q.path === home ? <Home20Regular /> : <HardDrive20Regular />))}
                      <TreeItem itemType={recent.length ? 'branch' : 'leaf'} value="quick:recent" title={recent.length ? undefined : 'Folders you start sessions in show here.'}>
                        <TreeItemLayout iconBefore={<History20Regular />}>Recent</TreeItemLayout>
                        {recent.length > 0 && openItems.has('quick:recent') && (
                          <Tree>{recent.map((r) => quick(`quick:recent:${r.path}`, tilde(r.path, home), r.path, <Folder20Filled className={s.folder} />))}</Tree>
                        )}
                      </TreeItem>
                      <TreeItem itemType={projects.length ? 'branch' : 'leaf'} value="quick:projects">
                        <TreeItemLayout iconBefore={<Briefcase20Regular />}>Projects</TreeItemLayout>
                        {projects.length > 0 && openItems.has('quick:projects') && (
                          <Tree>{projects.map((p) => quick(`quick:project:${p.path}`, p.name, p.path, <Briefcase20Regular />))}</Tree>
                        )}
                      </TreeItem>
                    </Tree>
                  </TreeItem>
                  <TreeItem itemType="branch" value="/" data-path="/" aria-selected={listing?.path === '/'} title="/" onClick={(ev) => { ev.preventDefault(); void go('/'); }}>
                    <TreeItemLayout className={listing?.path === '/' ? s.treeSel : undefined} iconBefore={<Desktop20Regular />}>This computer</TreeItemLayout>
                    {openItems.has('/') && <Tree>{branch('/')}</Tree>}
                  </TreeItem>
                </Tree>
              </div>
              <div className={s.right}>
                {listing && (
                  <div className={s.head}>
                    <Text weight="semibold" className={s.name} title={listing.path}>{tilde(listing.path, home)}</Text>
                    <Text size={200} className={s.muted}>{listing.entries.length === 1 ? '1 folder' : `${listing.entries.length} folders`}</Text>
                    {loading && <Spinner size="extra-tiny" data-testid="fb-loading" label="Reading…" />}
                  </div>
                )}
                {!listing && loading && <Spinner size="small" data-testid="fb-loading" label="Reading the folder…" />}
                {error && <MessageBar intent="error" data-testid="fb-error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
                {cut && <MessageBar intent="info" data-testid="fb-truncated"><MessageBarBody>{cut}</MessageBarBody></MessageBar>}
                {listing && listing.entries.length === 0 && (
                  <Text className={s.muted} data-testid="fb-empty">No subfolders here{hidden ? '' : ' (hidden folders, whose names start with a dot, show with Show hidden folders)'}.</Text>
                )}
                {listing && listing.entries.length > 0 && (
                  <List navigationMode="items" aria-label="Subfolders" data-testid="fb-list" className={s.list} onKeyUp={followKeys}>
                    {listing.entries.map((e) => {
                      const blocked = rowBlock(e);
                      return (
                        <ListItem key={e.path} value={e.path} data-testid="fb-row" data-path={e.path} data-locked={e.locked ? 'true' : 'false'} data-hidden={e.hidden ? 'true' : 'false'}
                          aria-disabled={blocked ? true : undefined} aria-current={sel === e.path ? true : undefined}
                          title={blocked ?? (e.link ? `A link to ${e.link}` : e.path)}
                          className={mergeClasses(s.row, sel === e.path && s.rowSel, !!blocked && s.rowBlocked)}
                          onClick={() => setSel(e.path)} onDoubleClick={() => openEntry(e)}
                          onKeyDown={(ev) => {
                            if (ev.key === 'Enter') { ev.preventDefault(); openEntry(e); }
                            else if (ev.key === ' ') { ev.preventDefault(); setSel(e.path); }
                          }}>
                          {folderIcon(e)}
                          <span className={s.name}>{e.name}</span>
                          <span className={s.notes}>
                            {e.project && <Badge appearance="tint" size="small">project</Badge>}
                            {e.link && <span>→ {tilde(e.link, home)}</span>}
                            {e.mount && <span>{e.mount}</span>}
                            {blocked && <span className={s.lock}><LockClosed16Regular />{blocked}</span>}
                          </span>
                        </ListItem>
                      );
                    })}
                  </List>
                )}
              </div>
            </div>
            <div className={s.foot}>
              <Text weight="semibold">Folder:</Text>
              <Text className={s.path} data-testid="fb-selected">{target || '—'}</Text>
              {kind && <Badge appearance="outline" data-testid="fb-kind">{kind}</Badge>}
              {why && <Text className={s.why} data-testid="fb-locked-why">{why}</Text>}
            </div>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Cancel</Button>
            <Button appearance="primary" data-testid="fb-pick" disabledFocusable={!target || !!why} title={why ?? undefined} onClick={() => { if (target && !why) onPick(target); }}>
              Use this folder
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
