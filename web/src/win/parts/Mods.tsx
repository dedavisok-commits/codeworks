import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Badge, Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Dropdown, Field, Input, MessageBar,
  MessageBarActions, MessageBarBody, MessageBarTitle, Option, Select, Spinner, Tab, TabList, Text, Tooltip, makeStyles, tokens,
} from '@fluentui/react-components';
import { ArrowDown12Regular, ArrowSync16Regular, ArrowUp12Regular, Dismiss16Regular, Search16Regular } from '@fluentui/react-icons';
import type { SessionView } from '../../lib/types';
import { VIEWS } from '../workbook';
import { ModEval } from './ModEval';
import { SlotBoundary, useSlotEntries } from '../../features/Slot';
import {
  CHECK_BADGE, CHECK_OPTIONS, HISTORY_WORDS, REACH_OPTIONS, REACH_ROWS, SCAN_KINDS, TAB_KEY, folderName, githubUrl, isRunning, modsApprove, modsCancel,
  modsCatalogue, modsCheck, modsDecline, modsInstall, modsMine, modsOff, modsLanguages, modsOn, modsProject, modsShelf, shortCommit, modsRefresh, modsRemove, modsRestart, modsUpdates, nextSort, paneNote,
  pollMs, reachBadge, relTime, sourceBadges, stageWord, versionText,
  type CheckDetail, type CheckState, type LanguageState, type ShelfState, type PlainCalls, type PluginCost, type HistoryEntry, type Job, type ListedRow, type MineState, type ModSummary, type ProjectState,
  type SessionMods, type SortKey, type SourcesState, type TurnOn, type Verdict,
} from './mods';

/**
 * The Mods window: Claude Code mods are add-ons whose code runs inside
 * Claude Code with the user's full access. Install freezes one exact version (a commit), an Opus check reads every file and gives
 * a plain verdict, and only then does the user turn it on for ONE project. It never updates by itself. Four tabs: Find more, Recommended (a short shipped list)
 * (the community catalogue plus Anthropic's directory), My mods (frozen and checked, wherever they are on) and This project
 * (what is on here, which running sessions have loaded it, Turn off and Emergency off, and the history). Job cards for this
 * project's installs and updates sit above the tabs. Project specific, as Waiting On You is: `project` is the real path.
 */

const useStyles = makeStyles({
  root: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: tokens.colorNeutralBackground1 },
  // A ready card's verdict can be long: up to three quarters of the window, its buttons kept in view (stickyActions).
  cards: { display: 'grid', gridAutoRows: 'max-content', gap: '8px', padding: '8px 10px', maxHeight: '75%', overflowY: 'auto', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, flexShrink: 0 },
  card: { display: 'grid', gridAutoRows: 'max-content', gap: '6px', padding: '8px 10px', borderRadius: '6px', border: `1px solid ${tokens.colorNeutralStroke2}`, borderLeft: `4px solid ${VIEWS.mods.color}`, background: tokens.colorNeutralBackground2, minWidth: 0 },
  head: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  tabs: { padding: '2px 6px 0', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, flexShrink: 0 },
  panel: { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: '8px 10px 12px', display: 'flex', flexDirection: 'column', gap: '8px', '& > *': { flexShrink: 0 } },
  filters: { display: 'flex', gap: '8px', alignItems: 'flex-end', flexWrap: 'wrap' },
  checks: { display: 'flex', gap: '4px', alignItems: 'center', flexWrap: 'wrap' },
  tableBox: { overflowX: 'auto' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: tokens.fontSizeBase300 },
  th: { textAlign: 'left', padding: '4px 6px', borderBottom: `2px solid ${tokens.colorNeutralStroke1}`, whiteSpace: 'nowrap', fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground2 },
  sortBtn: {
    display: 'inline-flex', alignItems: 'center', gap: '3px', margin: 0, padding: 0, border: 'none', background: 'transparent', color: 'inherit', font: 'inherit', cursor: 'pointer',
    ':hover': { textDecorationLine: 'underline' }, ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}`, outlineOffset: '2px' },
  },
  td: { padding: '5px 6px', borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, verticalAlign: 'top' },
  num: { textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' },
  nameCell: { minWidth: '220px', maxWidth: '420px' },
  clamp: { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, overflowWrap: 'anywhere' },
  item: { display: 'grid', gap: '4px', padding: '8px 10px', borderRadius: '6px', border: `1px solid ${tokens.colorNeutralStroke2}`, minWidth: 0 },
  actions: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' },
  stickyActions: { position: 'sticky', bottom: '-8px', padding: '6px 0', background: tokens.colorNeutralBackground2, zIndex: 1 },
  list: { margin: 0, paddingLeft: '18px', display: 'grid', gap: '2px', overflowWrap: 'anywhere' },
  plain: { margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: '2px', overflowWrap: 'anywhere' },
  disagree: { padding: '4px 8px', borderRadius: '4px', background: tokens.colorPaletteYellowBackground2, color: tokens.colorNeutralForeground1 },
  section: { fontWeight: tokens.fontWeightSemibold, marginTop: '6px' },
  muted: { color: tokens.colorNeutralForeground3 },
  small: { fontSize: tokens.fontSizeBase200 },
  red: { color: tokens.colorPaletteRedForeground1 },
  amber: { color: tokens.colorPaletteDarkOrangeForeground1 },
  mono: { fontFamily: tokens.fontFamilyMonospace, overflowWrap: 'anywhere' },
  pre: { margin: 0, padding: '8px', maxHeight: '260px', overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', background: tokens.colorNeutralBackground3, borderRadius: '4px', fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
  historyRow: { display: 'flex', gap: '8px', alignItems: 'baseline', flexWrap: 'wrap' },
  empty: { padding: '10px 4px', maxWidth: '640px' },
});

const say = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong. Try again.');
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
type Notice = { intent: 'success' | 'error' | 'info' | 'warning'; text: string };
type TabId = 'find' | 'recommended' | 'mine' | 'project';
const TABS: Array<{ id: TabId; label: string }> = [{ id: 'find', label: 'Find more' }, { id: 'recommended', label: 'Recommended' }, { id: 'mine', label: 'My mods' }, { id: 'project', label: 'This project' }];

/** The chosen tab is remembered per window in this browser tab only (sessionStorage; it may be blocked). */
function loadTab(key: string): TabId {
  try { const v = sessionStorage.getItem(key); if (v === 'find' || v === 'recommended' || v === 'mine' || v === 'project') return v; } catch { /* storage blocked */ }
  return 'find';
}
function saveTab(key: string, v: TabId) { try { sessionStorage.setItem(key, v); } catch { /* storage blocked */ } }

/* ---------------- the verdict ---------------- */

/** Fluent's tinted yellow is pale text on a pale ground: a yellow badge is filled (dark text on yellow) so it reads. */
const tintOr = (color: string): 'tint' | 'filled' => (color === 'warning' ? 'filled' : 'tint');
/** A badge stays on one line ("Writes or runs" broke in two in a narrow column). */
const NOWRAP = { whiteSpace: 'nowrap' } as const;
const REC_BADGE: Record<Verdict['recommendation'], { label: string; color: 'success' | 'warning' | 'danger' }> = {
  ok: { label: 'Looks fine', color: 'success' }, caution: { label: 'Use with care', color: 'warning' }, dont: { label: "The check says don't turn it on", color: 'danger' },
};

/** "What it costs and calls": the every-session token cost from Claude Code, and its calls in plain words. */
function CostAndCalls({ cost, calls, turnOn }: { cost?: PluginCost; calls?: PlainCalls; turnOn?: TurnOn }) {
  const s = useStyles();
  if (!cost && !calls) return null;
  const costText = cost ? cost.line : turnOn && !turnOn.allowed ? "Cost not available: a mod that can't be turned on is never loaded, not even to ask what it costs." : 'Cost not available: this mod was added before CodeWorks showed costs. Remove it and add it again to see it.';
  return (
    <div data-testid="mods-cost-calls" style={{ display: 'grid', gap: 4 }}>
      <Text weight="semibold">What it costs and calls</Text>
      <Text data-testid="mods-cost" data-parsed={cost?.parsed ? '1' : '0'}>{costText}</Text>
      {cost?.parsed && <Text size={200} className={s.muted}>Tokens are the small pieces of text Claude is billed and limited by. {cost.claudeVersion ? `Estimated by Claude Code ${cost.claudeVersion}.` : ''} Not a bill.</Text>}
      {calls && (calls.lines.length > 0 ? (
        <ul className={s.plain} data-testid="mods-calls">
          {calls.lines.map((l, i) => <li key={i} data-kind={l.kind} className={l.kind === 'spends' ? s.red : l.kind === 'unknown' ? s.amber : undefined}>{l.text}</li>)}
        </ul>
      ) : <Text data-testid="mods-calls-none">CodeWorks found no calls list in Claude Code's check of this mod.</Text>)}
    </div>
  );
}

/** The check's verdict in plain words: what it does, what it can reach and why, where data goes, and what to be careful about. */
function VerdictView({ verdict, draws, heading, cost, calls, turnOn }: { verdict: Verdict; draws?: string[]; heading?: string; cost?: PluginCost; calls?: PlainCalls; turnOn?: TurnOn }) {
  const s = useStyles();
  const pane = paneNote(draws, verdict.needsColumns);
  const rec = REC_BADGE[verdict.recommendation];
  return (
    <div style={{ display: 'grid', gap: 6 }} data-testid="mods-verdict">
      <div className={s.head}>
        {heading && <Text weight="semibold">{heading}</Text>}
        <Badge appearance={tintOr(rec.color)} color={rec.color} style={NOWRAP}>{rec.label}</Badge>
        <Text size={200} className={s.muted}>{plural(verdict.filesRead, 'file')} read</Text>
      </div>
      <Text data-testid="mods-verdict-summary">{verdict.summary}</Text>
      {(verdict.disagreements ?? []).length > 0 && (
        <div className={s.disagree} data-testid="mods-disagreements">
          <Text weight="semibold">Where a scan of the files disagreed with the check</Text>
          <ul className={s.list}>{(verdict.disagreements ?? []).map((d, i) => <li key={i}>{d}</li>)}</ul>
        </div>
      )}
      <ul className={s.plain} data-testid="mods-reaches">
        {REACH_ROWS.map(({ key, label }) => {
          const r = verdict.reaches[key];
          return <li key={key}><b>{label}</b>: {r.uses ? `Uses it: ${r.what} — why: ${r.why}` : "Doesn't use it"}</li>;
        })}
      </ul>
      <CostAndCalls cost={cost} calls={calls} turnOn={turnOn} />
      <Text>Where data goes: {verdict.dataGoesTo}</Text>
      <Text className={verdict.secrets.touches ? s.red : undefined} weight={verdict.secrets.touches ? 'semibold' : 'regular'} data-testid="mods-secrets" data-red={verdict.secrets.touches ? '1' : '0'}>
        {verdict.secrets.touches ? `Reaches for secrets (passwords, keys, logins): ${verdict.secrets.what}` : "Doesn't touch secrets (passwords, keys, logins)"}
      </Text>
      <Text className={verdict.offLimits.touches ? s.red : undefined} weight={verdict.offLimits.touches ? 'semibold' : 'regular'} data-testid="mods-offlimits" data-red={verdict.offLimits.touches ? '1' : '0'}>
        {verdict.offLimits.touches ? `Reaches for the off-limits places: ${verdict.offLimits.what}` : "Doesn't touch the off-limits places"}
      </Text>
      <Text>Changes what Claude does: {verdict.changesClaude}</Text>
      {verdict.concerns.length > 0 && (
        <div>
          <Text weight="semibold">Concerns</Text>
          <ul className={s.list} data-testid="mods-concerns">{verdict.concerns.map((c, i) => <li key={i}>{c}</li>)}</ul>
        </div>
      )}
      {pane && <Text data-testid="mods-pane">{pane}</Text>}
    </div>
  );
}

/** The warning or the refusal under a verdict: yellow with the reasons, or red with the reason it can't be turned on. */
function TurnOnBox({ turnOn }: { turnOn: TurnOn | undefined }) {
  if (turnOn && !turnOn.allowed) {
    return (
      <MessageBar intent="error" layout="multiline" data-testid="mods-notallowed">
        <MessageBarBody><MessageBarTitle>It can't be turned on</MessageBarTitle>{turnOn.why ?? "The check says it shouldn't be turned on."}</MessageBarBody>
      </MessageBar>
    );
  }
  if (turnOn?.warning) {
    return (
      <MessageBar intent="warning" layout="multiline" data-testid="mods-warning">
        <MessageBarBody><MessageBarTitle>Read this before you turn it on</MessageBarTitle>{turnOn.warning}</MessageBarBody>
      </MessageBar>
    );
  }
  return null;
}

/** What the check is and isn't, said plainly on every verdict. */
export const CHECK_LIMITS = 'How sure is this? Opus read every file of this exact version: that is the main check. CodeWorks\' own scan of the files is a hard backstop that refuses the clear cases (secrets, off-limits places, code fetched while it runs, a shell handed to another computer). Neither is a guarantee: a mod written to hide what it does can get past both.';

function CheckLimits() {
  const s = useStyles();
  return <Text size={200} className={s.muted} data-testid="mods-check-limits">{CHECK_LIMITS}</Text>;
}

/* ---------------- job cards ---------------- */

function FileList({ label, files }: { label: string; files: string[] }) {
  const s = useStyles();
  if (!files.length) return null;
  return (
    <div>
      <Text weight="semibold">{label} ({files.length})</Text>
      <ul className={s.list}>{files.map((f) => <li key={f} className={s.mono}>{f}</li>)}</ul>
    </div>
  );
}

function JobCard({ job, busy, draws, onCancel, onApprove, onDecline }: {
  job: Job; busy: boolean; draws?: string[]; onCancel(): void; onApprove(): void; onDecline(): void;
}) {
  const s = useStyles();
  const update = job.kind === 'update';
  const title = update ? `Newer version of ${job.name}` : job.name;
  const allowed = job.turnOn ? job.turnOn.allowed : true;
  return (
    <div className={s.card} data-testid="mods-job" data-stage={job.stage} data-kind={job.kind} aria-label={`${update ? 'Update' : 'Install'}: ${job.name}`} role="group">
      {isRunning(job.stage) && (
        <>
          <div className={s.head}>
            <Spinner size="tiny" />
            <Text weight="semibold">{title}</Text>
            <Text data-testid="mods-stage">{stageWord(job.stage)}</Text>
            <Button size="small" style={{ marginLeft: 'auto' }} onClick={onCancel} disabled={busy}>Cancel</Button>
          </div>
          <Text size={200} className={s.muted}>Nothing is turned on while this runs. When it is done you decide.</Text>
        </>
      )}
      {job.stage === 'ready' && job.verdict && (
        <>
          <Text weight="semibold">{update ? `${title}: what changed, checked` : `${title}: the check is done`}</Text>
          {update && job.changed && (
            <div data-testid="mods-changed">
              <FileList label="Files added" files={job.changed.added} />
              <FileList label="Files removed" files={job.changed.removed} />
              <FileList label="Files changed" files={job.changed.changed} />
            </div>
          )}
          <VerdictView verdict={job.verdict} draws={draws} cost={job.cost} calls={job.calls} turnOn={job.turnOn} />
          <TurnOnBox turnOn={job.turnOn} />
          <CheckLimits />
          <div className={`${s.actions} ${s.stickyActions}`}>
            {allowed && <Button appearance="primary" size="small" onClick={onApprove} disabled={busy}>{update ? 'Use the new version' : 'Turn on for this project'}</Button>}
            <Button size="small" onClick={onDecline} disabled={busy}>{update ? 'Keep this version' : "Don't add"}</Button>
          </div>
        </>
      )}
      {(job.stage === 'failed' || job.stage === 'cancelled' || (job.stage === 'ready' && !job.verdict)) && (
        <div className={s.head}>
          <Text weight="semibold">{title}</Text>
          <Text className={job.stage === 'failed' ? s.red : s.muted} data-testid="mods-job-error">
            {job.stage === 'cancelled' ? 'Cancelled.' : job.error ?? stageWord(job.stage === 'ready' ? 'failed' : job.stage)}
          </Text>
          <Button size="small" icon={<Dismiss16Regular />} style={{ marginLeft: 'auto' }} onClick={onDecline} disabled={busy}>Dismiss</Button>
        </div>
      )}
    </div>
  );
}

/* ---------------- Read the check ---------------- */

function CheckDialog({ modKey, name, onClose }: { modKey: string; name: string; onClose(): void }) {
  const s = useStyles();
  const [d, setD] = useState<CheckDetail | null>(null);
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let off = false;
    setErr(''); setD(null);
    modsCheck(modKey).then((x) => { if (!off) setD(x); }, (e) => { if (!off) setErr(say(e)); });
    return () => { off = true; };
  }, [modKey, tick]);
  const hits = d ? SCAN_KINDS.map((k) => ({ ...k, list: d.scan.hits[k.key] ?? [] })).filter((k) => k.list.length > 0) : [];
  return (
    <Dialog open onOpenChange={(_, x) => { if (!x.open) onClose(); }}>
      <DialogSurface aria-label={`The check of ${name}`} style={{ maxWidth: 'min(900px, calc(94vw / var(--cw-scale, 1)))', width: 'min(900px, calc(94vw / var(--cw-scale, 1)))' }}>
        <DialogBody>
          <DialogTitle>The check of {name}</DialogTitle>
          <DialogContent style={{ display: 'grid', gridAutoRows: 'max-content', alignContent: 'start', gap: 10, maxHeight: 'calc(70dvh / var(--cw-scale, 1))', overflowY: 'auto' }}>
            {err && <MessageBar intent="error"><MessageBarBody>{err}</MessageBarBody><MessageBarActions><Button size="small" onClick={() => setTick((t) => t + 1)}>Try again</Button></MessageBarActions></MessageBar>}
            {!d && !err && <Spinner size="tiny" label="Reading the check…" labelPosition="after" style={{ justifyContent: 'flex-start' }} />}
            {d && (
              <>
                <VerdictView verdict={d.record.verdict} draws={d.record.draws} cost={d.record.cost} calls={d.record.calls} turnOn={d.record.turnOn} />
                <TurnOnBox turnOn={d.record.turnOn} />
                <CheckLimits />
                {d.record.status === 'approved' && d.record.turnOn.allowed && d.record.verdict.recommendation !== 'dont' && <ModEval modKey={d.record.key} />}
                <Text weight="semibold">What a scan of the files found</Text>
                <Text size={200} className={s.muted}>A scan that doesn't depend on the check: {plural(d.scan.files.length, 'file')}, listed here by what they seem to do. Each line is a file and the line number in it.</Text>
                {hits.length === 0 ? <Text>The scan found nothing in any of these groups.</Text> : hits.map((k) => (
                  <div key={k.key} data-testid={`mods-scan-${k.key}`}>
                    <Text weight="semibold">{k.label} ({d.scan.counts?.[k.key] ?? k.list.length}{(d.scan.counts?.[k.key] ?? 0) > k.list.length ? `, ${k.list.length} shown` : ''})</Text>
                    <ul className={s.plain}>{k.list.map((h, i) => <li key={i}><span className={s.mono}>{h.file}:{h.line}</span> <span className={s.muted}>{h.text}</span></li>)}</ul>
                  </div>
                ))}
                <Text weight="semibold">Claude Code's own validation</Text>
                <Text className={d.validate.ok ? undefined : s.red}>{d.validate.ok ? 'Claude Code would load it.' : "Claude Code wouldn't load it."}</Text>
                {d.validate.errors.length > 0 && <ul className={s.list}>{d.validate.errors.map((x, i) => <li key={i} className={s.red}>{x}</li>)}</ul>}
                {d.validate.warnings.length > 0 && <ul className={s.list}>{d.validate.warnings.map((x, i) => <li key={i}>{x}</li>)}</ul>}
                {d.validate.notes.length > 0 && (
                  <div>
                    <Text size={200} className={s.muted}>Its notes on the calls and settings each part uses:</Text>
                    <ul className={s.list}>{d.validate.notes.map((x, i) => <li key={i}>{x}</li>)}</ul>
                  </div>
                )}
                <Text weight="semibold">What the check wrote, word for word</Text>
                <pre className={s.pre} data-testid="mods-raw">{d.raw}</pre>
              </>
            )}
          </DialogContent>
          <DialogActions><Button onClick={onClose}>Close</Button></DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/* ---------------- Recommended ---------------- */

/** A short shipped list (the Starter shelf), by what you are building. Install goes through the same download, check and
 *  decision as any mod; this tab only recommends, and Find more still lists everything. */
function Recommended({ project, jobs, mineSig, onInstalled }: { project: string; jobs: Job[]; mineSig: string; onInstalled(job: Job): void }) {
  const s = useStyles();
  const [shelf, setShelf] = useState<ShelfState | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const jobSig = jobs.map((j) => `${j.id}:${j.stage}`).join(',');
  useEffect(() => {
    let off = false;
    modsShelf().then((x) => { if (!off) { setShelf(x); setErr(''); } }, (e) => { if (!off) setErr(say(e)); });
    return () => { off = true; };
  }, [jobSig, mineSig]);
  if (err && !shelf) return <MessageBar intent="error"><MessageBarBody>{err}</MessageBarBody></MessageBar>;
  if (!shelf) return <Spinner size="tiny" label="Reading the list…" labelPosition="after" style={{ justifyContent: 'flex-start' }} />;
  const entries = shelf.entries ?? [];
  const stacks = [...new Set(entries.map((e) => e.stack))];
  const install = async (rowId: string) => {
    setBusy(rowId); setErr('');
    try { onInstalled(await modsInstall(rowId, project)); } catch (e) { setErr(say(e)); } finally { setBusy(null); }
  };
  return (
    <div style={{ display: 'grid', gap: 8 }} data-testid="mods-recommended">
      <Text size={200} className={s.muted}>A short list that comes with CodeWorks, chosen on {shelf.checkedOn} after CodeWorks' file scan and Claude Code's own check; the full Opus check runs when you install. Each is one exact version. Installing one is the same as installing any mod: it is downloaded, checked by Claude Code and by Opus, and nothing is turned on until you say so. Find more still lists every mod.</Text>
      {err && <MessageBar intent="error"><MessageBarBody>{err}</MessageBarBody></MessageBar>}
      {stacks.map((st) => (
        <div key={st} data-testid="mods-shelf-stack">
          <Text weight="semibold">{st}</Text>
          {entries.filter((e) => e.stack === st).map((e) => {
            const job = jobs.find((j) => j.rowId === e.rowId && j.kind === 'install' && (isRunning(j.stage) || j.stage === 'ready'));
            return (
              <div key={e.id} className={s.item} data-testid="mods-shelf-item" data-id={e.id}>
                <div className={s.head}>
                  <Text weight="semibold" data-testid="mods-shelf-name">{e.name}</Text>
                  <Text size={200} className={s.muted}>version {shortCommit(e.pin.commit)}</Text>
                  <span style={{ marginLeft: 'auto' }}>
                    {e.installedKey ? <Text size={200} className={s.muted}>In My mods</Text>
                      : job || e.installing ? <Text size={200} className={s.muted}>{job?.stage === 'ready' ? 'Waiting for your decision (its card is at the top)' : 'Being checked (its card is at the top)'}</Text>
                      : <Button size="small" appearance="primary" disabled={busy !== null} aria-label={`Install ${e.name}`} onClick={() => void install(e.rowId)}>Install</Button>}
                  </span>
                </div>
                <Text>{e.why}</Text>
                {e.note && <Text size={200} data-testid="mods-shelf-note">{e.note}</Text>}
                {e.license && <Text size={200} className={s.muted} data-testid="mods-shelf-licence">Licence {e.license}{e.licenseChecked ? `, read on ${e.licenseChecked}` : ''}</Text>}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/* ---------------- Find more ---------------- */

const PAGE = 100;
const SORT_COLUMNS: Array<{ key: SortKey; label: string; num?: boolean }> = [
  { key: 'name', label: 'Name' }, { key: 'stars', label: 'Stars', num: true }, { key: 'installs', label: 'Installs', num: true },
  { key: 'updated', label: 'Updated' }, { key: 'reach', label: 'Reach' }, { key: 'check', label: 'Check' },
];

/** Plain words for a source that couldn't be read, or is shown from an older copy. */
function sourceNotes(src: SourcesState): string[] {
  const out: string[] = [];
  const one = (name: string, st: SourcesState['community'], rest: string) => {
    if (!st.ok) out.push(`The ${name} list couldn't be read${st.why ? `: ${st.why}` : '.'}${st.why && !/[.!?]$/.test(st.why) ? '.' : ''} ${rest}`.trim());
    else if (st.stale) out.push(`The ${name} list is from an older copy${st.why ? `: ${st.why}` : '.'}${st.why && !/[.!?]$/.test(st.why) ? '.' : ''}`);
  };
  one('community', src.community, "Showing Anthropic's only.");
  one('Anthropic', src.anthropic, 'Showing the community list only.');
  return out;
}

function FindMore({ project, jobs, onInstalled, onDraws }: { project: string; jobs: Job[]; onInstalled(job: Job): void; onDraws(rows: ListedRow[]): void }) {
  const s = useStyles();
  const [text, setText] = useState('');
  const [dText, setDText] = useState('');
  const [reach, setReach] = useState<string[]>([]);
  const [check, setCheck] = useState<CheckState[]>([]);
  const [source, setSource] = useState<'all' | 'community' | 'anthropic'>('all');
  const [installed, setInstalled] = useState(false);
  const [pane, setPane] = useState(false);
  const [order, setOrder] = useState<{ sort: SortKey; dir: 'asc' | 'desc' }>({ sort: 'stars', dir: 'desc' });
  const [rows, setRows] = useState<ListedRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [sources, setSources] = useState<SourcesState | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState('');
  const [again, setAgain] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [installing, setInstalling] = useState<string | null>(null);
  const seq = useRef(0);
  useEffect(() => { const h = setTimeout(() => setDText(text.trim()), 300); return () => clearTimeout(h); }, [text]);
  const base = { text: dText || undefined, sort: order.sort, dir: order.dir, reach, check, source, installed, pane, limit: PAGE };
  const sig = JSON.stringify(base);
  useEffect(() => {
    const mine = ++seq.current;
    setLoading(true); setErr('');
    modsCatalogue(base).then((p) => {
      if (mine !== seq.current) return;
      setRows(p.rows); setTotal(p.total); setSources(p.sources); setLoading(false); onDraws(p.rows);
    }, (e) => { if (mine !== seq.current) return; setErr(say(e)); setLoading(false); });
  }, [sig, again]);
  const loadMore = async () => {
    const mine = ++seq.current;
    setMore(true);
    try {
      const p = await modsCatalogue({ ...base, offset: rows.length });
      if (mine !== seq.current) return;
      setRows((r) => [...r, ...p.rows]); setTotal(p.total); setSources(p.sources); onDraws(p.rows);
    } catch (e) { if (mine === seq.current) setErr(say(e)); } finally { if (mine === seq.current) setMore(false); }
  };
  const refresh = async () => {
    setRefreshing(true); setErr('');
    try { await modsRefresh(); setAgain((n) => n + 1); } catch (e) { setErr(say(e)); } finally { setRefreshing(false); }
  };
  const install = async (r: ListedRow) => {
    setInstalling(r.id); setErr('');
    try { onInstalled(await modsInstall(r.id, project)); } catch (e) { setErr(say(e)); } finally { setInstalling(null); }
  };
  const jobOf = (id: string) => jobs.find((j) => j.rowId === id && j.kind === 'install' && (isRunning(j.stage) || j.stage === 'ready'));
  const notes = sources ? sourceNotes(sources) : [];
  const reachLabel = REACH_OPTIONS.filter((o) => reach.includes(o.value)).map((o) => o.label).join(', ');
  const checkLabel = CHECK_OPTIONS.filter((o) => check.includes(o.value)).map((o) => o.label).join(', ');
  return (
    <>
      <div className={s.filters} role="search" aria-label="Filter the list of mods">
        <Field label="Search">
          <Input contentBefore={<Search16Regular />} value={text} onChange={(_, d) => setText(d.value)} placeholder="Name, author, description" aria-label="Search the mods" />
        </Field>
        <Field label="Reach">
          <Dropdown multiselect placeholder="Any" value={reachLabel} selectedOptions={reach} onOptionSelect={(_, d) => setReach(d.selectedOptions)} aria-label="Reach" style={{ minWidth: 150 }}>
            {REACH_OPTIONS.map((o) => <Option key={o.value} value={o.value}>{o.label}</Option>)}
          </Dropdown>
        </Field>
        <Field label="Check">
          <Dropdown multiselect placeholder="Any" value={checkLabel} selectedOptions={check} onOptionSelect={(_, d) => setCheck(d.selectedOptions as CheckState[])} aria-label="Check" style={{ minWidth: 150 }}>
            {CHECK_OPTIONS.map((o) => <Option key={o.value} value={o.value}>{o.label}</Option>)}
          </Dropdown>
        </Field>
        <Field label="Source">
          <Select value={source} onChange={(_, d) => setSource(d.value as typeof source)} aria-label="Source">
            <option value="all">All</option><option value="community">Community</option><option value="anthropic">Anthropic</option>
          </Select>
        </Field>
        <div className={s.checks}>
          <Checkbox label="Installed only" checked={installed} onChange={(_, d) => setInstalled(!!d.checked)} />
          <Checkbox label="Side panes only" checked={pane} onChange={(_, d) => setPane(!!d.checked)} />
        </div>
        <Button icon={<ArrowSync16Regular />} onClick={() => void refresh()} disabled={refreshing}>{refreshing ? 'Refreshing…' : 'Refresh the list'}</Button>
      </div>
      {notes.map((n) => <MessageBar key={n} intent="warning" data-testid="mods-source-note"><MessageBarBody>{n}</MessageBarBody></MessageBar>)}
      {err && (
        <MessageBar intent="error" data-testid="mods-find-error"><MessageBarBody>{err}</MessageBarBody>
          <MessageBarActions><Button size="small" onClick={() => setAgain((n) => n + 1)}>Try again</Button></MessageBarActions>
        </MessageBar>
      )}
      <Text className={s.muted} data-testid="mods-total" aria-live="polite">{loading && total === null ? 'Reading the list…' : total === null ? '' : `${total.toLocaleString('en-US')} ${total === 1 ? 'mod' : 'mods'}`}</Text>
      {loading && total === null && <Spinner size="tiny" />}
      {total !== null && rows.length === 0 && !loading && !err && <Text className={s.empty} data-testid="mods-find-empty">No mods match. Clear a filter or the search to see more.</Text>}
      {rows.length > 0 && (
        <div className={s.tableBox}>
          <table className={s.table} aria-label="Mods you can add" aria-busy={loading}>
            <thead>
              <tr>
                {SORT_COLUMNS.slice(0, 1).map((c) => <SortHeader key={c.key} col={c} order={order} onSort={(k) => setOrder(nextSort(order, k))} />)}
                <th className={s.th} scope="col">Author</th>
                {SORT_COLUMNS.slice(1).map((c) => <SortHeader key={c.key} col={c} order={order} onSort={(k) => setOrder(nextSort(order, k))} />)}
                <th className={s.th} scope="col">Source</th>
                <th className={s.th} scope="col"><span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Add</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const rb = reachBadge(r.reach);
                const ck = CHECK_BADGE[r.check];
                const job = jobOf(r.id);
                return (
                  <tr key={r.id} data-testid="mods-row" data-id={r.id}>
                    <td className={`${s.td} ${s.nameCell}`}>
                      <div className={s.head} style={{ gap: 6 }}>
                        <Text weight="semibold" data-testid="mods-row-name">{r.name}</Text>
                        {r.archived && <Badge appearance="tint" color="subtle" size="small">Archived</Badge>}
                        {paneNote(r.draws, null) && <Badge appearance="outline" size="small" title={paneNote(r.draws, null)}>Side pane</Badge>}
                      </div>
                      {r.description && <div className={s.clamp} title={r.description}>{r.description}</div>}
                    </td>
                    <td className={s.td}>{r.author ?? ''}</td>
                    <td className={`${s.td} ${s.num}`}>{r.stars === null ? '' : r.stars.toLocaleString('en-US')}</td>
                    <td className={`${s.td} ${s.num}`}>{r.installs === null ? '' : r.installs.toLocaleString('en-US')}</td>
                    <td className={s.td} style={{ whiteSpace: 'nowrap' }}>{relTime(r.updatedAt)}</td>
                    <td className={s.td}><Badge appearance={tintOr(rb.color)} color={rb.color} style={NOWRAP} title={(r.reach?.labels ?? []).join(', ') || undefined}>{rb.label}</Badge></td>
                    <td className={s.td}><Badge appearance={tintOr(ck.color)} color={ck.color} style={NOWRAP}>{ck.label}</Badge></td>
                    <td className={s.td}><div className={s.checks}>{sourceBadges(r).map((b) => <Badge key={b} appearance="outline" size="small">{b}</Badge>)}</div></td>
                    <td className={s.td} style={{ minWidth: 130 }}>
                      {r.installedKey ? <Text size={200} className={s.muted}>In My mods</Text>
                        : job ? <Text size={200} className={s.muted}>{job.stage === 'ready' ? 'Waiting for your decision' : 'Being checked'}</Text>
                        : !r.installable ? <Text size={200} className={s.muted}>{r.whyNot ?? "Can't be added"}</Text>
                        : <Button size="small" appearance="primary" aria-label={`Install ${r.name}`} onClick={() => void install(r)} disabled={installing !== null}>Install</Button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {total !== null && rows.length < total && (
        <div><Button onClick={() => void loadMore()} disabled={more}>{more ? 'Loading…' : 'Load more'}</Button> <Text size={200} className={s.muted}>{rows.length.toLocaleString('en-US')} of {total.toLocaleString('en-US')} shown</Text></div>
      )}
    </>
  );
}

function SortHeader({ col, order, onSort }: { col: { key: SortKey; label: string; num?: boolean }; order: { sort: SortKey; dir: 'asc' | 'desc' }; onSort(k: SortKey): void }) {
  const s = useStyles();
  const on = order.sort === col.key;
  return (
    <th className={`${s.th} ${col.num ? s.num : ''}`} scope="col" aria-sort={on ? (order.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className={s.sortBtn} onClick={() => onSort(col.key)} aria-label={`Sort by ${col.label}`} data-testid={`mods-sort-${col.key}`}>
        {col.label}{on && (order.dir === 'asc' ? <ArrowUp12Regular /> : <ArrowDown12Regular />)}
      </button>
    </th>
  );
}

/* ---------------- My mods ---------------- */

function SourceLink({ mod }: { mod: Pick<ModSummary, 'pin'> }) {
  return <a href={githubUrl(mod.pin)} target="_blank" rel="noreferrer noopener" title="The exact version this was frozen at, on GitHub">{versionText(mod.pin)}</a>;
}

function MyMods({ project, mine, error, onReload, onRead, onNotice, onProject, setMine, onJobs }: {
  project: string; mine: MineState | null; error: string; onReload(): void; onRead(m: ModSummary): void; onNotice(n: Notice): void;
  onProject(p: ProjectState): void; setMine(m: MineState): void; onJobs(): void;
}) {
  const s = useStyles();
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ModSummary | null>(null);
  const [newest, setNewest] = useState<Record<string, string>>({});
  const running = useRef(false);
  const run = async (key: string, fn: () => Promise<void>) => {
    if (running.current) return; // a quick second click, before the buttons re-render disabled
    running.current = true;
    setBusy(key);
    try { await fn(); } catch (e) { onNotice({ intent: 'error', text: say(e) }); } finally { running.current = false; setBusy(null); }
  };
  if (error && !mine) return <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody><MessageBarActions><Button size="small" onClick={onReload}>Try again</Button></MessageBarActions></MessageBar>;
  if (!mine) return <Spinner size="tiny" label="Reading your mods…" labelPosition="after" style={{ justifyContent: 'flex-start' }} />;
  if (mine.mods.length === 0) return <Text className={s.empty} data-testid="mods-mine-empty">You haven't added any mods yet. Find one in Find more; it is checked first, and nothing is turned on until you say so.</Text>;
  return (
    <>
      {mine.mods.map((m) => {
        const here = m.onIn.includes(project);
        const canOn = m.status === 'approved' && m.turnOn.allowed && !here;
        return (
          <div key={m.key} className={s.item} data-testid="mods-mine-item" data-key={m.key}>
            <div className={s.head}>
              <Text weight="semibold">{m.name}</Text>
              <Badge appearance={m.status === 'approved' ? 'tint' : 'filled'} color={m.status === 'approved' ? 'success' : 'warning'} style={NOWRAP}>{m.status === 'approved' ? 'Approved' : 'Waiting for your decision'}</Badge>
              <Text size={200}><SourceLink mod={m} /></Text>
            </div>
            <Text>{m.summary}</Text>
            {m.headroomNote && <Text size={200} data-testid="mods-headroom">{m.headroomNote}</Text>}
            {m.cost && <Text size={200} className={s.muted} data-testid="mods-cost-chip" data-parsed={m.cost.parsed ? '1' : '0'}>{`Cost: ${m.cost.chip}`}</Text>}
            <Text size={200} className={s.muted} data-testid="mods-mine-where">{m.onIn.length ? `On for: ${m.onIn.map(folderName).join(', ')}` : 'Not on for any project'}</Text>
            {paneNote(m.draws, m.needsColumns) && <Text size={200}>{paneNote(m.draws, m.needsColumns)}</Text>}
            {newest[m.key] && <Text size={200} data-testid="mods-newest">{newest[m.key]}</Text>}
            <div className={s.actions}>
              <Button size="small" onClick={() => onRead(m)} aria-label={`Read the check of ${m.name}`}>Read the check</Button>
              <Button size="small" disabled={busy !== null} aria-label={`Check for updates of ${m.name}`} onClick={() => void run(m.key, async () => {
                const r = await modsUpdates(m.key, project);
                if ('upToDate' in r && r.upToDate) setNewest((x) => ({ ...x, [m.key]: 'shelf' in r && r.shelf ? 'This is the version the Recommended list pins; a newer one may be in Find more' : 'This is the newest version' }));
                else { setNewest((x) => ({ ...x, [m.key]: 'A newer version was found. Its card, with what changed, is at the top.' })); onJobs(); }
              })}>Check for updates</Button>
              {canOn && <Button size="small" appearance="primary" disabled={busy !== null} aria-label={`Turn on ${m.name} for this project`} onClick={() => void run(m.key, async () => {
                onProject(await modsOn(project, m.key));
                onNotice({ intent: 'success', text: `${m.name} is on for this project. Restart the sessions that should have it: see This project.` });
                onReload();
              })}>Turn on for this project</Button>}
              {m.onIn.length === 0 && <Button size="small" disabled={busy !== null} aria-label={`Remove ${m.name}`} onClick={() => setRemoving(m)}>Remove</Button>}
            </div>
          </div>
        );
      })}
      {removing && (
        <Dialog open onOpenChange={(_, d) => { if (!d.open) setRemoving(null); }}>
          <DialogSurface aria-label={`Remove ${removing.name}`}>
            <DialogBody>
              <DialogTitle>Remove {removing.name}?</DialogTitle>
              <DialogContent>It isn't on for any project. Removing it deletes its frozen files and its check. You can add it again from Find more, and it is checked again then.</DialogContent>
              <DialogActions>
                <Button onClick={() => setRemoving(null)}>Keep it</Button>
                <Button appearance="primary" disabled={busy !== null} onClick={() => { const m = removing; setRemoving(null); void run(m.key, async () => { setMine(await modsRemove(m.key)); }); }}>Remove it</Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </>
  );
}

/* ---------------- Language help ---------------- */

/** The project's languages and whether a language server (a program that understands the language's code the way an editor
 *  does, so Claude sees type errors right after an edit) is there. Reports only; the install command is shown for the person to run. */
function LanguageHelp({ project }: { project: string }) {
  const s = useStyles();
  const [st, setSt] = useState<LanguageState | null>(null);
  const [err, setErr] = useState('');
  const [again, setAgain] = useState(0);
  const [copied, setCopied] = useState('');
  useEffect(() => {
    let off = false;
    setSt(null); setErr('');
    modsLanguages(project, again > 0).then((x) => { if (!off) { setSt(x); setErr(''); } }, (e) => { if (!off) setErr(say(e)); });
    return () => { off = true; };
  }, [project, again]);
  const copy = async (id: string, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(id); } catch { setCopied(''); }
  };
  if (err && !st) return <Text size={200} className={s.muted} data-testid="mods-lang-error">Language help isn't available: {err}</Text>;
  if (!st) return null;
  const langs = st.languages ?? [];
  return (
    <div data-testid="mods-lang" style={{ display: 'grid', gap: 6 }}>
      <div className={s.head}><Text className={s.section}>Language help for this project</Text><Button size="small" style={{ marginLeft: 'auto' }} onClick={() => setAgain((n) => n + 1)} data-testid="mods-lang-again">Check again</Button></div>
      <Text size={200} className={s.muted}>A language server is a program that understands one language's code the way an editor does. With one running, Claude Code sees type errors right after an edit. This only looks and reports: nothing here installs or runs a program, and a mod that starts one is still checked and turned on like any other. CodeWorks' tools folder is not on a session's PATH yet, so Claude Code will not use a copy installed there until that part is built.</Text>
      {langs.length === 0 && <Text className={s.muted} data-testid="mods-lang-none">No code files for a language CodeWorks knows were found{st.truncated ? ' in the part of the project it looked at' : ''}.</Text>}
      {langs.map((l) => (
        <div key={l.id} className={s.item} data-testid="mods-lang-item" data-id={l.id}>
          <div className={s.head}>
            <Text weight="semibold">{l.label}</Text>
            <Text size={200} className={s.muted}>{plural(l.files, 'file')}</Text>
            <Badge appearance="tint" color={l.foundAt ? 'success' : 'informative'} style={NOWRAP} data-testid="mods-lang-state">{l.foundAt ? 'Name found on PATH' : 'Not on PATH'}</Badge>
          </div>
          <Text size={200}>{l.program}{l.foundAt ? ` has a file with that name at ${l.foundAt} (not checked or run).` : ' has no file with that name on CodeWorks\' PATH.'}{l.pinned === 'matches' ? ' The lock file in CodeWorks\' tools folder records the pinned version and hash (the installed files are not checked).' : l.pinned === 'differs' ? ' The lock file in CodeWorks\' tools folder records something other than the pinned version and hash.' : ''}</Text>
          {l.blocked && <Text size={200} className={s.amber} data-testid="mods-lang-blocked">{l.blocked}</Text>}
          {l.command && !l.blocked && l.pinned !== 'matches' && (
            <div className={s.head}>
              <Text size={200} className={s.mono} data-testid="mods-lang-command">{l.command}</Text>
              <Button size="small" aria-label={`Copy the command for ${l.label}`} onClick={() => void copy(l.id, l.command!)}>{copied === l.id ? 'Copied' : 'Copy'}</Button>
            </div>
          )}
          {l.otherWay && <Text size={200} className={s.muted}>{l.otherWay}</Text>}
          {l.plugin && <Text size={200} className={s.muted}>Claude Code also needs a mod that names the program; look for "{l.plugin}" in Find more. Memory use of a running server: {l.memory}.</Text>}
        </div>
      ))}
    </div>
  );
}

/* ---------------- This project ---------------- */

const RESTART_TIP = 'Restarts the session with the same conversation, so it loads the mod';

function RestartButton({ session, done, busy, onRestart }: { session: SessionMods; done: boolean; busy: boolean; onRestart(): void }) {
  return (
    <Tooltip content={RESTART_TIP} relationship="description">
      <Button size="small" aria-label={`Restart session ${session.name}`} onClick={onRestart} disabled={busy || done}>{done ? 'Restarted' : 'Restart session'}</Button>
    </Tooltip>
  );
}


function ThisProject({ project, state, error, onReload, onNotice, onState }: {
  project: string; state: ProjectState | null; error: string; onReload(): void; onNotice(n: Notice): void; onState(p: ProjectState): void;
}) {
  const s = useStyles();
  const [busy, setBusy] = useState<string | null>(null);
  const [restarted, setRestarted] = useState<ReadonlySet<string>>(() => new Set());
  const [emergency, setEmergency] = useState<{ key: string; name: string } | null>(null);
  const running = useRef(false);
  const run = async (key: string, fn: () => Promise<void>) => {
    if (running.current) return; // a quick second click, before the buttons re-render disabled
    running.current = true;
    setBusy(key);
    try { await fn(); } catch (e) { onNotice({ intent: 'error', text: say(e) }); } finally { running.current = false; setBusy(null); }
  };
  const restart = (sess: SessionMods) => run(`restart:${sess.tmux}`, async () => {
    await modsRestart(sess.tmux);
    setRestarted((r) => new Set(r).add(sess.tmux));
    onNotice({ intent: 'success', text: `${sess.name} was restarted with the same conversation.` });
    onReload();
  });
  if (error && !state) return <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody><MessageBarActions><Button size="small" onClick={onReload}>Try again</Button></MessageBarActions></MessageBar>;
  if (!state) return <Spinner size="tiny" label="Reading this project's mods…" labelPosition="after" style={{ justifyContent: 'flex-start' }} />;
  const history: HistoryEntry[] = [...state.history].sort((a, b) => b.at - a.at);
  // From the server, so it is still there when the window is opened again: mods sessions still have loaded though they
  // aren't on here any more (turned off, or an older version an update replaced).
  const offList = state.lingering ?? [];
  return (
    <>
      {state.on.length === 0 && offList.length === 0 && <Text className={s.empty} data-testid="mods-project-empty">No mods on for this project yet. Find one in Find more.</Text>}
      {state.on.map((m) => {
        const pane = paneNote(m.draws, m.needsColumns);
        return (
          <div key={m.key} className={s.item} data-testid="mods-on-item" data-key={m.key}>
            <div className={s.head}>
              <Text weight="semibold">{m.name}</Text>
              <Text size={200}><SourceLink mod={m} /></Text>
            </div>
            <Text>{m.summary}</Text>
            {m.refused && <Text className={s.red} weight="semibold" data-testid="mods-refused">Not loaded: {m.refused}</Text>}
            {pane && <Text size={200}>{pane}</Text>}
            <div data-testid="mods-loaded">
              {state.sessions.length === 0 && <Text size={200} className={s.muted}>No session of this project is running right now. It loads when one starts.</Text>}
              {m.loadedIn.length > 0 && <Text size={200}>Loaded in: {m.loadedIn.map((x) => x.name).join(', ')}</Text>}
              {m.notLoadedIn.length > 0 && (
                <div style={{ display: 'grid', gap: 4 }}>
                  <Text size={200}>Not loaded yet in: {m.notLoadedIn.map((x) => x.name).join(', ')}</Text>
                  <div className={s.actions}>{m.notLoadedIn.map((x) => <RestartButton key={x.tmux} session={x} done={restarted.has(x.tmux)} busy={busy !== null} onRestart={() => void restart(x)} />)}</div>
                </div>
              )}
            </div>
            <div className={s.actions}>
              <Button size="small" disabled={busy !== null} aria-label={`Turn off ${m.name}`} onClick={() => void run(m.key, async () => {
                const had = m.loadedIn.length;
                onState(await modsOff(project, m.key));
                onNotice({ intent: 'success', text: `${m.name} is off for this project.${had ? ' Restart the sessions that still have it loaded (listed below) to take it out.' : ''}` });
              })}>Turn off</Button>
              <Button size="small" disabled={busy !== null} aria-label={`Emergency off ${m.name}`} onClick={() => setEmergency(m)}>Emergency off</Button>
            </div>
          </div>
        );
      })}
      {offList.map((t) => (
        <div key={t.key} className={s.item} data-testid="mods-off-item" data-key={t.key}>
          <Text weight="semibold">{t.name} is not on here, but running sessions still have it loaded</Text>
          <Text size={200}>Restart them to take it out, or use Emergency off:</Text>
          <div className={s.actions}>
            {t.loadedIn.map((x) => <RestartButton key={x.tmux} session={x} done={restarted.has(x.tmux)} busy={busy !== null} onRestart={() => void restart(x)} />)}
            <Button size="small" disabled={busy !== null} aria-label={`Emergency off ${t.name}`} onClick={() => setEmergency({ key: t.key, name: t.name })}>Emergency off</Button>
          </div>
        </div>
      ))}
      {state.available.length > 0 && (
        <>
          <Text className={s.section}>Approved mods not on here</Text>
          {state.available.map((m) => (
            <div key={m.key} className={s.item} data-testid="mods-available-item" data-key={m.key}>
              <div className={s.head}><Text weight="semibold">{m.name}</Text><Text size={200}><SourceLink mod={m} /></Text></div>
              <Text>{m.summary}</Text>
              {m.headroomNote && <Text size={200} data-testid="mods-headroom">{m.headroomNote}</Text>}
              <div className={s.actions}>
                {m.turnOn.allowed
                  ? <Button size="small" appearance="primary" disabled={busy !== null} aria-label={`Turn on ${m.name}`} onClick={() => void run(m.key, async () => {
                    onState(await modsOn(project, m.key));
                    onNotice({ intent: 'success', text: `${m.name} is on for this project. Restart the sessions that should have it.` });
                  })}>Turn on</Button>
                  : <Text size={200} className={s.red}>{m.turnOn.why ?? "The check says it shouldn't be turned on."}</Text>}
              </div>
            </div>
          ))}
        </>
      )}
      <LanguageHelp project={project} />
      <Text className={s.section}>History</Text>
      {history.length === 0 ? <Text className={s.muted} data-testid="mods-history-empty">Nothing has happened with mods in this project yet.</Text> : (
        <ul className={s.plain} data-testid="mods-history">
          {history.map((h, i) => (
            <li key={`${h.at}-${i}`} className={s.historyRow} data-testid="mods-history-item">
              <Text size={200} className={s.muted} title={new Date(h.at).toLocaleString()}>{relTime(h.at)}</Text>
              <Text>{HISTORY_WORDS[h.what] ?? h.what}</Text>
              <Text weight="semibold">{h.name}</Text>
              {h.detail && <Text size={200} className={s.muted}>{h.detail}</Text>}
            </li>
          ))}
        </ul>
      )}
      {emergency && (
        <Dialog open onOpenChange={(_, d) => { if (!d.open) setEmergency(null); }}>
          <DialogSurface aria-label={`Emergency off ${emergency.name}`}>
            <DialogBody>
              <DialogTitle>Emergency off for {emergency.name}?</DialogTitle>
              <DialogContent>Turns it off and restarts every session of this project that loaded it, right now. The conversations are kept.</DialogContent>
              <DialogActions>
                <Button onClick={() => setEmergency(null)}>Cancel</Button>
                <Button appearance="primary" onClick={() => {
                  const m = emergency; setEmergency(null);
                  void run(m.key, async () => {
                    const p = await modsOff(project, m.key, true);
                    onState(p);
                    const names = p.restarted ?? [];
                    onNotice({ intent: 'success', text: `${m.name} is off.${names.length ? ` Restarted: ${names.join(', ')}. The conversations are kept.` : ' No running session had it loaded.'}` });
                  });
                }}>Emergency off</Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </>
  );
}

/* ---------------- the window ---------------- */

/** `project`: the project folder the session was started in (the worksheet opens this window only for a session in a project). */
export default function ModsView({ session, project }: { session: SessionView; project: string }) {
  const s = useStyles();
  const tabKey = `${TAB_KEY}:${session.id}`;
  const [tab, setTabState] = useState<TabId>(() => loadTab(tabKey));
  // A tab a feature adds (slot mods.tab) is named `feature:<id>:<label>`; it takes the panel under the tabs.
  const featureTabs = useSlotEntries('mods.tab');
  const [featureTab, setFeatureTab] = useState<string | null>(null);
  const featureEntry = featureTab ? featureTabs.find((e) => `feature:${e.feature}:${e.label}` === featureTab) : undefined;
  const setTab = (t: TabId) => { setTabState(t); saveTab(tabKey, t); };
  const [proj, setProj] = useState<ProjectState | null>(null);
  const [projErr, setProjErr] = useState('');
  const [mine, setMine] = useState<MineState | null>(null);
  const [mineErr, setMineErr] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [reading, setReading] = useState<ModSummary | null>(null);
  const [jobBusy, setJobBusy] = useState<string | null>(null);
  const alive = useRef(true);
  const draws = useRef(new Map<string, string[]>());

  // Every answer about the project, a poll's or a button's, takes a number: an older answer arriving late (a poll sent
  // before Turn on) never brings back the state from before (a card that was used).
  const projSeq = useRef(0);
  const setProjFresh = useCallback((p: ProjectState) => { projSeq.current++; setProj(p); }, []);
  const loadProject = useCallback(async (): Promise<ProjectState | null> => {
    const mine = ++projSeq.current;
    try {
      const p = await modsProject(project);
      if (alive.current && mine === projSeq.current) { setProj(p); setProjErr(''); }
      return p;
    } catch (e) { if (alive.current && mine === projSeq.current) setProjErr(say(e)); return null; }
  }, [project]);
  const loadMine = useCallback(async () => {
    try { const m = await modsMine(); if (alive.current) { setMine(m); setMineErr(''); } } catch (e) { if (alive.current) setMineErr(say(e)); }
  }, []);

  // Asks about this project: every 2 seconds while a job works, else every 10; stops when the window closes.
  useEffect(() => {
    alive.current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      const p = await loadProject();
      if (!alive.current) return;
      timer = setTimeout(() => void tick(), p ? pollMs(p.jobs) : pollMs(undefined));
    };
    void tick();
    return () => { alive.current = false; if (timer) clearTimeout(timer); };
  }, [loadProject]);
  useEffect(() => { if (tab === 'mine') void loadMine(); }, [tab, loadMine]);
  // A job that finishes or goes away changes My mods too.
  const jobSig = (proj?.jobs ?? []).map((j) => `${j.id}:${j.stage}`).join(',');
  useEffect(() => { if (mine) void loadMine(); }, [jobSig]);

  const jobs = proj?.jobs ?? [];
  // One card action at a time, held in a ref: a quick second click arrives before React has re-rendered the disabled button.
  const acting = useRef(false);
  const act = async (id: string, fn: () => Promise<void>) => {
    if (acting.current) return;
    acting.current = true;
    setJobBusy(id); setNotice(null);
    try { await fn(); } catch (e) { setNotice({ intent: 'error', text: say(e) }); } finally { acting.current = false; setJobBusy(null); }
  };
  const approve = (j: Job) => act(j.id, async () => {
    setProjFresh(await modsApprove(j.id, project));
    setNotice({ intent: 'success', text: j.kind === 'update' ? `${j.name} now uses the new version. Restart the sessions that have it loaded to switch them over.` : `${j.name} is on for this project. Restart the sessions that should have it: see This project.` });
    setTab('project');
  });
  const decline = (j: Job) => act(j.id, async () => { setMine(await modsDecline(j.id)); await loadProject(); });
  const cancel = (j: Job) => act(j.id, async () => { await modsCancel(j.id); await loadProject(); });
  const rememberDraws = useCallback((rows: ListedRow[]) => { for (const r of rows) draws.current.set(r.id, r.draws); }, []);

  return (
    <div className={s.root} data-testid="mods-window">
      {jobs.length > 0 && (
        <div className={s.cards} data-testid="mods-cards">
          {jobs.map((j) => <JobCard key={j.id} job={j} busy={jobBusy === j.id} draws={j.draws ?? draws.current.get(j.rowId)} onCancel={() => void cancel(j)} onApprove={() => void approve(j)} onDecline={() => void decline(j)} />)}
        </div>
      )}
      <div className={s.tabs}>
        <TabList selectedValue={featureEntry ? featureTab! : tab} size="small" aria-label="Mods"
          onTabSelect={(_, d) => { const v = String(d.value); if (v.startsWith('feature:')) setFeatureTab(v); else { setFeatureTab(null); setTab(v as TabId); } }}>
          {TABS.map((t) => <Tab key={t.id} value={t.id}>{t.label}</Tab>)}
          {featureTabs.map((e) => <Tab key={`feature:${e.feature}:${e.label}`} value={`feature:${e.feature}:${e.label}`} data-feature={e.feature}>{e.label}</Tab>)}
        </TabList>
      </div>
      {featureEntry ? (
        <div className={s.panel} role="tabpanel" aria-label={featureEntry.label}>
          <SlotBoundary title={featureEntry.title} resetKey={featureTab}><featureEntry.render session={session} project={project} /></SlotBoundary>
        </div>
      ) : <div className={s.panel} role="tabpanel" aria-label={TABS.find((t) => t.id === tab)!.label}>
        {notice && (
          <MessageBar intent={notice.intent} layout="multiline" data-testid="mods-notice">
            <MessageBarBody>{notice.text}</MessageBarBody>
            <MessageBarActions containerAction={<Button size="small" appearance="transparent" aria-label="Dismiss this message" icon={<Dismiss16Regular />} onClick={() => setNotice(null)} />} />
          </MessageBar>
        )}
        {tab === 'find' && (
          <FindMore project={project} jobs={jobs} onDraws={rememberDraws} onInstalled={() => { setNotice({ intent: 'info', text: 'Added to the queue. Its card is at the top: it downloads one exact version, then it is checked. Nothing is turned on yet.' }); void loadProject(); }} />
        )}
        {tab === 'recommended' && (
          <Recommended project={project} jobs={jobs} mineSig={(mine?.mods ?? []).map((m) => m.key).join(',')} onInstalled={() => { setNotice({ intent: 'info', text: 'Added to the queue. Its card is at the top: it downloads one exact version, then it is checked. Nothing is turned on yet.' }); void loadProject(); }} />
        )}
        {tab === 'mine' && (
          <MyMods project={proj?.project ?? project} mine={mine} error={mineErr} onReload={() => void loadMine()} onRead={setReading} onNotice={setNotice} onProject={setProjFresh} setMine={setMine} onJobs={() => void loadProject()} />
        )}
        {tab === 'project' && <ThisProject project={project} state={proj} error={projErr} onReload={() => void loadProject()} onNotice={setNotice} onState={setProjFresh} />}
        {projErr && proj && <Text size={200} className={s.red} data-testid="mods-poll-error">Couldn't refresh just now: {projErr}</Text>}
      </div>}
      {reading && <CheckDialog modKey={reading.key} name={reading.name} onClose={() => setReading(null)} />}
    </div>
  );
}

export type { ReactNode };
