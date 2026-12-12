import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, Input, Select, Spinner, Text, makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { Open16Regular, ChevronDown16Regular, ChevronRight16Regular } from '@fluentui/react-icons';
import type { SessionView } from '../../lib/types';
import { useApp } from '../../store/app';
import { VIEWS } from '../workbook';
import { CopyButton } from '../views';
import { fmtTime } from './askClaude';
import { useClock } from './statusLine';
import SealedFrame from './SealedFrame';
import { SEAL_BLOCKED_TEXT, type SealBlockReason } from './sealedPage';
import {
  SORT_LABELS, SORT_MODES, fetchArtifact, fetchArtifactPage, fetchArtifacts, filterArtifacts, isClaudeArtifactUrl, linkOnlyText, loadKept, postSeen, skippedText, saveKept, sortArtifacts,
  type ArtifactList, type ArtifactPage, type ArtifactRecord, type ArtifactSummary, type ArtifactVersion, type KeptState, type SortMode,
} from './artifacts';

/**
 * The Artifacts window: every artifact this project's sessions published to
 * claude.ai, with every version. Left: search, sort and the list. Right: the chosen artifact's page, shown from the copy
 * CodeWorks saved when it was published, in a sealed frame (SealedFrame.tsx: it cannot reach CodeWorks or the network), with
 * buttons to open it on claude.ai, copy its link and look at earlier versions. A "new" badge marks a publish that has not
 * been opened yet; nothing flashes, alerts or makes a sound for it.
 */

const useStyles = makeStyles({
  root: { height: '100%', minHeight: 0, background: tokens.colorNeutralBackground1 },
  split: { width: '6px', display: 'flex', justifyContent: 'center', cursor: 'col-resize', borderLeft: `1px solid ${tokens.colorNeutralStroke2}`, ':hover > div': { background: '#2563eb' } },
  grip: { width: '4px', height: '100%', background: 'transparent', borderRadius: '3px', transition: 'background .15s' },
  left: { display: 'grid', gridTemplateRows: 'auto minmax(0, 1fr)', gridTemplateColumns: 'minmax(0, 1fr)', height: '100%', minHeight: 0, minWidth: 0 },
  tools: { display: 'grid', gap: '6px', padding: '8px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, minWidth: 0 },
  list: { overflowY: 'auto', overflowX: 'hidden', padding: '6px 8px 12px', display: 'flex', flexDirection: 'column', gap: '3px', minHeight: 0, '& > *': { flexShrink: 0 } },
  row: {
    display: 'grid', gap: '1px', width: '100%', minWidth: 0, padding: '6px 8px', margin: 0, border: `1px solid transparent`, borderRadius: '6px', background: 'transparent', color: 'inherit',
    textAlign: 'left', fontFamily: 'inherit', fontSize: tokens.fontSizeBase300, cursor: 'pointer',
    ':hover': { background: tokens.colorSubtleBackgroundHover }, ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '-2px' },
  },
  rowOn: { background: tokens.colorNeutralBackground2, borderTopColor: tokens.colorNeutralStroke2, borderRightColor: tokens.colorNeutralStroke2, borderBottomColor: tokens.colorNeutralStroke2, borderLeftColor: VIEWS.artifacts.color, borderLeftWidth: '3px' },
  line: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 },
  title: { fontWeight: tokens.fontWeightSemibold, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, flex: '1 1 auto' },
  note: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  error: { color: tokens.colorPaletteRedForeground1 },
  empty: { display: 'grid', gap: '8px', padding: '10px 6px', maxWidth: '520px' },
  right: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, minWidth: 0 },
  head: { display: 'grid', gap: '4px', padding: '8px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, minWidth: 0 },
  headTitle: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
  buttons: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' },
  versions: { maxHeight: '140px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '2px', padding: '4px', borderRadius: '6px', border: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2 },
  versionOn: { background: tokens.colorNeutralBackground1, fontWeight: tokens.fontWeightSemibold },
  strip: { padding: '4px 10px', fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, overflowWrap: 'anywhere' },
  stage: { flex: '1 1 0', minHeight: '80px', minWidth: 0, position: 'relative', overflow: 'hidden', background: tokens.colorNeutralBackground3, '& iframe': { width: '100%', height: '100%', border: 0, display: 'block' } },
  center: { position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', justifyItems: 'center', gap: '8px', textAlign: 'center', padding: '16px' },
});

/** How often the list is asked again while the one-time look through earlier sessions is running. */
const BACKFILL_POLL_MS = 3000;

/** The list, reloaded when the window opens, on every artifacts event and (while the one-time pass runs) every few seconds. */
function useArtifactList(project: string) {
  const version = useApp((a) => a.artifactsVersion);
  const [state, setState] = useState<{ project: string; data: ArtifactList | null; error: string }>({ project, data: null, error: '' });
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    try {
      const data = await fetchArtifacts(project);
      if (n === seq.current) setState({ project, data, error: '' });
    } catch (e) {
      if (n === seq.current) setState((cur) => ({ project, data: cur.project === project ? cur.data : null, error: (e as Error).message }));
    }
  }, [project]);
  useEffect(() => { void reload(); }, [reload, version]);
  const mine = state.project === project;
  const running = mine && state.data?.backfill.state === 'running';
  useEffect(() => {
    if (!running) return;
    const h = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) void reload(); }, BACKFILL_POLL_MS);
    return () => clearInterval(h);
  }, [running, reload]);
  return { data: mine ? state.data : null, error: mine ? state.error : '' };
}

/** The chosen artifact's record (every version), asked again when its list row says it changed. */
function useRecord(project: string, id: string, updatedAt: number) {
  const [state, setState] = useState<{ id: string; rec: ArtifactRecord | null; error: string }>({ id: '', rec: null, error: '' });
  useEffect(() => {
    if (!id) return;
    let live = true;
    fetchArtifact(project, id).then(
      (rec) => { if (live) setState({ id, rec, error: rec ? '' : 'This artifact is no longer saved.' }); },
      (e: Error) => { if (live) setState((cur) => ({ id, rec: cur.id === id ? cur.rec : null, error: e.message })); },
    );
    return () => { live = false; };
  }, [project, id, updatedAt]);
  const mine = state.id === id;
  return { rec: mine ? state.rec : null, error: mine ? state.error : '' };
}

/** One version's page, with its files inlined by the server. Nothing is asked for a link-only version. */
function usePage(project: string, id: string, v: ArtifactVersion | null) {
  const n = v && !v.linkOnly ? v.n : 0;
  const key = n ? `${id}:${n}` : '';
  const [state, setState] = useState<{ key: string; page: ArtifactPage | null; error: string }>({ key: '', page: null, error: '' });
  useEffect(() => {
    if (!key) return;
    let live = true;
    fetchArtifactPage(project, id, n).then(
      (page) => { if (live) setState({ key, page, error: '' }); },
      (e: Error) => { if (live) setState({ key, page: null, error: e.message }); },
    );
    return () => { live = false; };
  }, [project, id, n, key]);
  const mine = !!key && state.key === key;
  return { key, page: mine ? state.page : null, error: mine ? state.error : '', loading: !!key && !mine };
}

const rowNote = (a: ArtifactSummary, now: number) =>
  [`v${a.versions}`, a.latest.sessionName, fmtTime(a.latest.at || a.updatedAt, now), a.latest.linkOnly ? 'link only' : ''].filter(Boolean).join(' · ');

function openOnClaude(url: string): void {
  if (isClaudeArtifactUrl(url)) window.open(url, '_blank', 'noopener,noreferrer');
}

/** `project`: the project folder the session was started in. `winId`: this window, which keeps its state under it. */
export default function ArtifactsView({ session, project, winId }: { session: SessionView; project: string; winId: string }) {
  const s = useStyles();
  const now = useClock(30_000);
  const [kept, setKept] = useState<KeptState>(() => loadKept(winId));
  const patch = (p: Partial<KeptState>) => setKept((k) => ({ ...k, ...p }));
  useEffect(() => { saveKept(winId, kept); }, [winId, kept]);

  const { data, error } = useArtifactList(project);
  const all = data?.artifacts ?? null;
  const shown = useMemo(() => (all ? sortArtifacts(filterArtifacts(all, kept.q), kept.sort) : []), [all, kept.q, kept.sort]);
  const summary = all?.find((a) => a.id === kept.id) ?? null;

  const { rec, error: recError } = useRecord(project, summary ? summary.id : '', summary?.updatedAt ?? 0);
  // The version on show: the one picked, else always the newest (so a new publish shows at once).
  const version = rec ? (kept.n !== null ? rec.versions.find((v) => v.n === kept.n) : undefined) ?? rec.versions[0] ?? null : null;
  const { key: pageKey, page, error: pageError, loading } = usePage(project, summary ? summary.id : '', version);

  // Opening an artifact marks it seen, and so does a publish that arrives while it is open.
  const seenFor = useRef('');
  useEffect(() => {
    if (!summary) return;
    if (summary.isNew || seenFor.current !== summary.id) { seenFor.current = summary.id; void postSeen(project, summary.id); }
  }, [project, summary?.id, summary?.isNew, summary?.updatedAt]);

  const [blocked, setBlocked] = useState<{ key: string; reason: SealBlockReason } | null>(null);
  const url = summary?.url ?? '';
  const total = rec?.versions.length ?? summary?.versions ?? 0;
  // Versions are numbered here by their place in time (oldest is 1), not by the store's n: a link found later in an old
  // transcript has a higher n than a copy caught before it.
  const noOf = (v: { n: number }) => (rec ? total - rec.versions.findIndex((x) => x.n === v.n) : v.n);
  const shownNo = version ? noOf(version) : summary?.versions ?? 0;
  const meta = version
    ? [`Version ${shownNo} of ${total}`, fmtTime(version.at, now), version.sessionName, version.label].filter(Boolean).join(' · ')
    : summary ? [`Version ${shownNo || total} of ${total}`, fmtTime(summary.latest.at, now), summary.latest.sessionName].filter(Boolean).join(' · ') : '';
  const linkOnly = version ? version.linkOnly : false;

  return (
    <PanelGroup direction="horizontal" className={s.root} data-testid="artifacts-window" data-session={session.id}
      onLayout={(sizes) => { if (sizes[0] >= 15 && sizes[0] <= 85) patch({ split: Math.round(sizes[0] * 10) / 10 }); }}>
      <Panel defaultSize={kept.split} minSize={18} order={1}>
        <div className={s.left}>
          <div className={s.tools}>
            <Input size="small" value={kept.q} placeholder="Search title, session or link" aria-label="Search artifacts" data-testid="artifacts-search"
              onChange={(_, d) => patch({ q: d.value })} />
            <Select size="small" value={kept.sort} aria-label="Sort artifacts" data-testid="artifacts-sort" onChange={(e) => patch({ sort: e.target.value as SortMode })}>
              {SORT_MODES.map((m) => <option key={m} value={m}>{SORT_LABELS[m]}</option>)}
            </Select>
            {data?.backfill.state === 'running' && <Text size={200} className={s.muted} data-testid="artifacts-backfill">Looking through earlier sessions for artifacts…</Text>}
          </div>
          <div className={s.list} data-testid="artifacts-list">
            {error && !all && <Text className={s.error} role="alert">{`Could not load the artifacts: ${error}`}</Text>}
            {all === null && !error && <Spinner size="tiny" label="Loading…" />}
            {all && all.length === 0 && (
              <div className={s.empty} data-testid="artifacts-empty">
                <Text>No artifacts yet. When a session in this project publishes one, its page and link are saved here, every version.</Text>
              </div>
            )}
            {all && all.length > 0 && shown.length === 0 && <Text size={200} className={s.muted} data-testid="artifacts-nomatch">Nothing matches that search.</Text>}
            {shown.map((a) => (
              <button key={a.id} type="button" className={mergeClasses(s.row, a.id === kept.id && s.rowOn)} aria-current={a.id === kept.id ? 'true' : undefined}
                data-testid="artifacts-row" data-id={a.id} data-new={a.isNew ? 'true' : 'false'}
                onClick={() => { setBlocked(null); patch(a.id === kept.id ? {} : { id: a.id, n: null }); }}>
                <span className={s.line}>
                  <span className={s.title} title={a.title} data-testid="artifacts-row-title">{a.title}</span>
                  {a.isNew && <Badge appearance="filled" color="informative" size="small" style={{ flexShrink: 0 }} data-testid="artifacts-new">new</Badge>}
                </span>
                <span className={s.note} data-testid="artifacts-row-note">{rowNote(a, now)}</span>
              </button>
            ))}
          </div>
        </div>
      </Panel>
      <PanelResizeHandle className={s.split} data-testid="artifacts-split" title="Drag to size the list"><div className={s.grip} /></PanelResizeHandle>
      <Panel minSize={25} order={2}>
        <div className={s.right}>
          {!summary ? (
            <div className={s.stage} style={{ flex: '1 1 auto' }}>
              <div className={s.center} data-testid="artifacts-none">
                <Text className={s.muted}>{all && all.length ? 'Pick an artifact on the left to see it here.' : 'Nothing to show yet.'}</Text>
              </div>
            </div>
          ) : (
            <>
              <div className={s.head} data-testid="artifacts-head">
                <Text weight="semibold" size={400} className={s.headTitle} title={rec?.title ?? summary.title} data-testid="artifacts-title">{rec?.title ?? summary.title}</Text>
                <Text size={200} className={s.muted} data-testid="artifacts-meta">{meta}</Text>
                <div className={s.buttons}>
                  <Button size="small" appearance="primary" icon={<Open16Regular />} disabled={!isClaudeArtifactUrl(url)} data-testid="artifacts-open"
                    onClick={() => openOnClaude(url)} title="Open the live page on claude.ai in a new tab">Open on claude.ai</Button>
                  {isClaudeArtifactUrl(url) && <CopyButton text={url} label="Copy link" title="Copy the claude.ai link to the clipboard" />}
                  <Button size="small" appearance="secondary" icon={kept.earlier ? <ChevronDown16Regular /> : <ChevronRight16Regular />} aria-expanded={kept.earlier}
                    data-testid="artifacts-earlier-toggle" onClick={() => patch({ earlier: !kept.earlier })}>Earlier versions</Button>
                </div>
                {kept.earlier && (
                  <div className={s.versions} data-testid="artifacts-versions">
                    {!rec && !recError && <Spinner size="tiny" />}
                    {(rec?.versions ?? []).map((v) => (
                      <button key={v.n} type="button" className={mergeClasses(s.row, v.n === version?.n && s.versionOn)} style={{ padding: '3px 6px' }} data-testid="artifacts-version" data-n={v.n}
                        aria-current={v.n === version?.n ? 'true' : undefined}
                        onClick={() => { setBlocked(null); patch({ n: v.n === rec?.versions[0]?.n ? null : v.n }); }}>
                        <span className={s.note} style={{ color: 'inherit' }}>
                          {[`Version ${noOf(v)}`, fmtTime(v.at, now), v.sessionName, v.label, v.linkOnly ? 'link only' : ''].filter(Boolean).join(' · ')}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {!linkOnly && <div className={s.strip} data-testid="artifacts-copy-note">A saved copy: claude.ai's live features (shared data, connectors, comments, downloads) don't run here. Open on claude.ai for the live page.</div>}
              {page && page.missing.length > 0 && (
                <div className={s.strip} data-testid="artifacts-missing">
                  {`${page.missing.length} ${page.missing.length === 1 ? 'file this page refers to was' : 'files this page refers to were'} not kept, so ${page.missing.length === 1 ? 'it' : 'some parts'} may not show.`}
                </div>
              )}
              {version && skippedText(version.skipped) && (
                <div className={s.strip} data-testid="artifacts-skipped">{skippedText(version.skipped)}</div>
              )}
              {blocked && blocked.key === pageKey && (
                <div className={s.strip} role="alert" data-testid="artifacts-blocked">{SEAL_BLOCKED_TEXT[blocked.reason]}</div>
              )}
              <div className={s.stage} data-testid="artifacts-stage">
                {recError && !rec ? <div className={s.center}><Text className={s.error} role="alert">{recError}</Text></div>
                  : linkOnly ? (
                    <div className={s.center} data-testid="artifacts-linkonly">
                      <Text>{version ? linkOnlyText(version) : ''}</Text>
                      <Button size="small" appearance="primary" icon={<Open16Regular />} disabled={!isClaudeArtifactUrl(url)} onClick={() => openOnClaude(url)} data-testid="artifacts-open-link">Open on claude.ai</Button>
                    </div>
                  ) : pageError ? <div className={s.center}><Text className={s.error} role="alert" data-testid="artifacts-page-error">{`Could not load this version: ${pageError}`}</Text></div>
                    : loading || !version ? <div className={s.center}><Spinner size="small" label="Loading…" /></div>
                      : page && page.kind !== 'none' ? (
                        <SealedFrame key={pageKey} html={page.html} kind={page.kind} title={version.title || rec?.title || summary.title} onBlocked={(reason) => setBlocked({ key: pageKey, reason })} />
                      ) : <div className={s.center} data-testid="artifacts-nopage"><Text className={s.muted}>No page was kept for this version.</Text></div>}
              </div>
            </>
          )}
        </div>
      </Panel>
    </PanelGroup>
  );
}
