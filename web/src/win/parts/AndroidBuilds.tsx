import { useEffect, useRef, useState } from 'react';
import { Badge, Button, Dropdown, MessageBar, MessageBarBody, Option, Spinner, Text, makeStyles, tokens } from '@fluentui/react-components';
import { ArrowClockwise16Regular, ChevronDown16Regular, ChevronRight16Regular, Copy16Regular, Send16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { recordCopy } from '../../lib/clipboard';
import type { SessionView } from '../../lib/types';
import { ago } from './actions';
import { flat } from './android';
import {
  BUILD_COMMAND, asList, buildErrorMessage, buildLineWhere, fmtBytes, fmtDuration, permName, playTargetProblem, playText, sdkText, trackText, versionText,
  type AppDetail, type AppListItem, type Badging, type BuildDetail, type BuildSummary, type Play,
} from './androidBuilds';
import { putInMessageBox } from './messageBox';

/**
 * Android builds window (Android tools round 2): what the project sessions published into the drop
 * folder (~/android/apps). Per app the latest build (built or failed, version, when, how long, project and commit,
 * file sizes, Android versions, processor types, permissions), its warnings and errors (an error line goes to Claude as
 * data), the Gradle log, the build history and the Play status. Read only: CodeWorks never builds or signs anything.
 */

const useStyles = makeStyles({
  wrap: { display: 'grid', gridTemplateRows: 'auto 1fr', height: '100%', minHeight: 0 },
  bar: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', padding: '6px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  body: { overflowY: 'auto', padding: '12px 14px', display: 'grid', gap: '12px', alignContent: 'start' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(380px, 1fr))', gap: '12px', alignItems: 'start' },
  box: { display: 'grid', gap: '8px', padding: '10px 12px', borderRadius: '8px', border: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2, minWidth: 0 },
  kv: { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 12px', fontSize: tokens.fontSizeBase200, minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
  errLine: {
    display: 'grid', gridTemplateColumns: '1fr auto', gap: '8px', alignItems: 'start', textAlign: 'left', width: '100%', padding: '4px 6px', borderRadius: '4px',
    border: `1px solid transparent`, background: 'transparent', color: tokens.colorPaletteRedForeground1, cursor: 'pointer', font: 'inherit',
    ':hover': { background: tokens.colorNeutralBackground1Hover, border: `1px solid ${tokens.colorNeutralStroke2}` },
  },
  log: { margin: 0, maxHeight: '520px', overflow: 'auto', padding: '8px 10px', borderRadius: '6px', background: tokens.colorNeutralBackground3 },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: tokens.fontSizeBase200, '& td, & th': { padding: '3px 8px', textAlign: 'left', borderBottom: `1px solid ${tokens.colorNeutralStroke3}` } },
});

const ok = (b: { ok: boolean; broken?: string }) => b.ok && !b.broken;
const when = (iso: string) => { const t = Date.parse(iso); return Number.isFinite(t) ? t : null; };
const POLL_MS = 15_000;
const PICK_KEY = 'cw-android-builds-app';

export default function AndroidBuilds({ session }: { session: SessionView }) {
  const s = useStyles();
  const [apps, setApps] = useState<AppListItem[] | null>(null);
  const [listErr, setListErr] = useState('');
  const [picked, setPicked] = useState(() => { try { return localStorage.getItem(PICK_KEY) ?? ''; } catch { return ''; } });
  const [detail, setDetail] = useState<AppDetail | null>(null);
  const [detailErr, setDetailErr] = useState('');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () => void api<unknown>('/api/android/apps').then((r) => { if (alive) { setApps(asList<AppListItem>(r, 'apps')); setListErr(''); } })
      .catch((e) => { if (alive) { setListErr((e as Error).message); setApps((a) => a ?? []); } });
    load();
    const h = setInterval(() => { if (document.visibilityState !== 'hidden') load(); }, POLL_MS);
    return () => { alive = false; clearInterval(h); };
  }, [tick]);
  // The app shown: the one picked (while it is still there), else the one built most recently.
  const newest = (apps ?? []).slice().sort((a, b) => (when(b.latest?.builtAt ?? '') ?? 0) - (when(a.latest?.builtAt ?? '') ?? 0))[0];
  const pkg = apps?.some((a) => a.package === picked) ? picked : newest?.package ?? '';
  const latestBuild = apps?.find((a) => a.package === pkg)?.latest?.build ?? '';
  useEffect(() => {
    if (!pkg) { setDetail(null); return; }
    let alive = true;
    void api<AppDetail>(`/api/android/apps/${encodeURIComponent(pkg)}`).then((r) => { if (alive) { setDetail(r && Array.isArray(r.builds) ? r : null); setDetailErr(''); } })
      .catch((e) => { if (alive) setDetailErr((e as Error).message); });
    return () => { alive = false; };
  }, [pkg, latestBuild, tick]);
  const pick = (p: string) => { setPicked(p); try { localStorage.setItem(PICK_KEY, p); } catch { /* blocked */ } };
  const shown = detail?.package === pkg ? detail : null;

  return (
    <div className={s.wrap} data-testid="android-builds">
      <div className={s.bar}>
        <Text weight="semibold">Android builds</Text>
        {apps && apps.length > 1 && (
          <Dropdown size="small" aria-label="App" value={pkg} selectedOptions={[pkg]} onOptionSelect={(_, d) => d.optionValue && pick(d.optionValue)} style={{ minWidth: 260 }}>
            {apps.map((a) => (
              <Option key={a.package} value={a.package} text={a.package}>{`${a.package}${a.latest ? ` · ${versionText(a.latest)}${ok(a.latest) ? '' : ' · failed'}` : ' · no builds'}`}</Option>
            ))}
          </Dropdown>
        )}
        {apps && apps.length === 1 && <Text className={s.muted}>{pkg}</Text>}
        <span style={{ flex: 1 }} />
        <Button size="small" appearance="subtle" icon={<ArrowClockwise16Regular />} onClick={() => setTick((t) => t + 1)}>Look again</Button>
      </div>
      <div className={s.body}>
        {listErr && <MessageBar intent="error"><MessageBarBody>Couldn't read the drop folder: {listErr}</MessageBarBody></MessageBar>}
        {apps === null ? <Spinner size="small" label="Reading the drop folder…" />
          : !apps.length ? <NoBuilds />
            : detailErr && !shown ? <MessageBar intent="error"><MessageBarBody>Couldn't read {pkg}: {detailErr}</MessageBarBody></MessageBar>
              : !shown ? <Spinner size="small" />
                : !shown.latest ? <NoBuilds pkg={pkg} />
                  : <AppBuilds session={session} detail={shown} latest={shown.latest} />}
      </div>
    </div>
  );
}

/** "No builds yet": what the drop folder is, and the command a project session runs. */
function NoBuilds({ pkg }: { pkg?: string }) {
  const s = useStyles();
  return (
    <div className={s.box} data-testid="no-builds" style={{ maxWidth: 900 }}>
      <Text size={500} weight="semibold">{pkg ? `No builds of ${pkg} yet` : 'No builds yet'}</Text>
      <Text>
        Each Android project's own Claude session builds its app and publishes the result into the drop folder (apps, in this server's Android tools folder), one folder per app.
        CodeWorks only shows what is published there: it never builds or signs anything itself.
      </Text>
      {/* The build command is the edition's (profile androidBuildCommand); one with none set says where the builds go instead. */}
      {BUILD_COMMAND ? (
        <>
          <Text size={200} className={s.muted}>The project's session runs this after each build (in place of &lt;folder&gt;, the project folder):</Text>
          <div style={{ display: 'flex', gap: 8, alignItems: 'start' }}>
            <pre className={s.mono} style={{ margin: 0, flex: 1, padding: '8px 10px', borderRadius: 6, background: tokens.colorNeutralBackground3 }} data-testid="build-command">{BUILD_COMMAND}</pre>
            <Copy text={BUILD_COMMAND} />
          </div>
        </>
      ) : (
        <Text size={200} className={s.muted} data-testid="build-command-none">
          This server has no build command set up: a project's session files each build in the drop folder as apps/&lt;package&gt;/builds/&lt;version&gt;-&lt;time&gt;/ with its build.json (Help › Android builds says how).
        </Text>
      )}
    </div>
  );
}

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState<'' | 'ok' | 'err'>('');
  const copy = async () => {
    recordCopy(text, 'Android builds');
    try { await navigator.clipboard.writeText(text); setDone('ok'); } catch { setDone('err'); }
    setTimeout(() => setDone(''), 1800);
  };
  return <Button size="small" appearance="subtle" icon={<Copy16Regular />} onClick={() => void copy()}>{done === 'ok' ? 'Copied' : done === 'err' ? "Couldn't copy" : 'Copy'}</Button>;
}

function AppBuilds({ session, detail, latest }: { session: SessionView; detail: AppDetail; latest: BuildDetail }) {
  const s = useStyles();
  const [logBuild, setLogBuild] = useState(latest.build);
  useEffect(() => setLogBuild(latest.build), [latest.build]);
  const logOf = detail.builds.find((b) => b.build === logBuild) ?? latest;
  return (
    <>
      <div className={s.grid}>
        <LatestCard b={latest} />
        <Problems session={session} b={latest} />
        <div style={{ display: 'grid', gap: 12, minWidth: 0 }}>
          {detail.play && <PlayBox play={detail.play} />}
          <History builds={detail.builds} logBuild={logBuild} onLog={setLogBuild} />
        </div>
      </div>
      {logOf.hasLog
        ? <GradleLog key={`${detail.package}/${logOf.build}`} pkg={detail.package} build={logOf.build} latest={logOf.build === latest.build} />
        : <Text size={200} className={s.muted}>Build {logOf.build} has no Gradle log.</Text>}
    </>
  );
}

function LatestCard({ b }: { b: BuildDetail }) {
  const s = useStyles();
  const t = when(b.builtAt);
  const bad = b.badging.find((x) => x.badging)?.badging as Badging | undefined;
  const badErr = b.badging.filter((x) => x.error);
  return (
    <div className={s.box} data-testid="latest-build">
      <div style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <Text size={500} weight="bold" data-testid="build-state" style={{ color: ok(b) ? tokens.colorPaletteGreenForeground1 : tokens.colorPaletteRedForeground1 }}>
          {ok(b) ? '✓ Built' : '✗ Failed'}
        </Text>
        <Text size={400} weight="semibold">{versionText(b)}</Text>
        <Text size={200} className={s.muted}>latest build</Text>
      </div>
      {b.broken && <MessageBar intent="warning"><MessageBarBody>{b.broken}: this build can't be read properly.</MessageBarBody></MessageBar>}
      <div className={s.kv}>
        <span className={s.muted}>When</span><span title={b.builtAt}>{t ? `${ago(t)} · ${new Date(t).toLocaleString()}` : '—'}</span>
        <span className={s.muted}>How long</span><span>{typeof b.durationMs === 'number' ? fmtDuration(b.durationMs) : '—'}</span>
        <span className={s.muted}>Project</span><span style={{ wordBreak: 'break-all' }}>{b.project ? flat(b.project, 300) : '—'}</span>
        <span className={s.muted} title="The git commit the project was on">Commit</span><span>{b.commit ? flat(b.commit, 12) : '—'}</span>
        {b.tasks.length > 0 && <><span className={s.muted} title="What Gradle was asked to do">Gradle tasks</span><span>{b.tasks.join(' ')}</span></>}
        <span className={s.muted}>Files</span>
        <span data-testid="build-files">
          {b.artifacts.length ? b.artifacts.map((a) => (
            <div key={a.file} style={{ wordBreak: 'break-all' }}>
              {a.file} · <b>{a.kind.toUpperCase()}</b> {a.variant} · {a.missing ? <span style={{ color: tokens.colorPaletteRedForeground1 }}>missing</span> : fmtBytes(a.bytes)}
            </div>
          )) : 'None'}
        </span>
        {bad && <>
          <span className={s.muted} title="minSdk: the oldest Android version the app installs on">Runs on</span><span>{bad.minSdk !== undefined ? `${sdkText(bad.minSdk)} and newer` : '—'}</span>
          <span className={s.muted} title="targetSdk: the Android version the app is written for (Play requires a recent one)">Targets</span><span>
            {sdkText(bad.targetSdk)}
            {playTargetProblem(bad.targetSdk) && <div data-testid="play-target" style={{ color: tokens.colorPaletteRedForeground1 }}>⚠ {playTargetProblem(bad.targetSdk)}</div>}
          </span>
          <span className={s.muted} title="compileSdk: the Android version it was compiled against">Compiled with</span><span>{sdkText(bad.compileSdk)}</span>
          <span className={s.muted} title="ABIs: the processor types its native code is built for">Processor types</span>
          <span>{bad.abis.length ? bad.abis.join(', ') : 'Any (no native code)'}</span>
          <span className={s.muted}>Permissions</span>
          <span title={bad.permissions.map(permName).join('\n')}>{bad.permissions.length}</span>
          <span className={s.muted} title="A debug build can be inspected with debugging tools; Play does not accept one">Debug build</span>
          <span>{bad.debuggable ? 'Yes' : 'No'}</span>
        </>}
      </div>
      {badErr.map((x) => <Text key={x.file} size={200} style={{ color: tokens.colorPaletteDarkOrangeForeground1 }}>{x.file}: {flat(x.error ?? '', 300)}</Text>)}
    </div>
  );
}

type Note = { intent: 'success' | 'warning' | 'error'; text: string } | null;

function Problems({ session, b }: { session: SessionView; b: BuildDetail }) {
  const s = useStyles();
  const [note, setNote] = useState<Note>(null);
  const [allWarn, setAllWarn] = useState(false);
  const send = async (line: string) => {
    setNote(null);
    try {
      const where = await putInMessageBox(session, buildErrorMessage(line, { package: b.package, build: b.build, project: b.project, versionText: versionText(b) }));
      setNote({ intent: 'success', text: where === 'terminal' ? "Typed into Claude's input line in the terminal (not sent). Press Enter there to send."
        : where === 'other-tab' ? "In this session's message box: switch to its tab and press Send." : 'Added to the message box. Type a note and press Send.' });
      setTimeout(() => setNote(null), 6000);
    } catch (e) { setNote({ intent: 'warning', text: `It wasn't put in the message box: ${(e as Error).message}` }); }
  };
  const warns = allWarn ? b.warnings : b.warnings.slice(0, 20);
  return (
    <div className={s.box} data-testid="build-problems">
      <Text weight="semibold">Errors <Badge appearance={b.errors.length ? 'filled' : 'outline'} color={b.errors.length ? 'danger' : 'informative'}>{b.errors.length}</Badge>
        {' '}· Warnings <Badge appearance="outline" color={b.warnings.length ? 'warning' : 'informative'}>{b.warnings.length}</Badge></Text>
      {note && <MessageBar intent={note.intent}><MessageBarBody>{note.text}</MessageBarBody></MessageBar>}
      {b.errors.length > 0 && <Text size={200} className={s.muted}>Click an error to send it to Claude (it goes in the message box; you press Send).</Text>}
      {b.errors.map((l, i) => {
        const where = buildLineWhere(l);
        return (
          <button key={i} type="button" className={s.errLine} onClick={() => void send(l)} title="Send to Claude" data-testid="build-error">
            <span className={s.mono}>{l}{where && <span className={s.muted}>{`\n${where.file}:${where.line}`}</span>}</span>
            <Send16Regular />
          </button>
        );
      })}
      {!b.errors.length && !b.ok && <Text size={200}>The build failed without error lines: see the Gradle log below.</Text>}
      {warns.length > 0 && (
        <div style={{ display: 'grid', gap: 2 }} data-testid="build-warnings">
          {warns.map((l, i) => <div key={i} className={s.mono} style={{ color: tokens.colorPaletteDarkOrangeForeground1 }}>{l}</div>)}
          {b.warnings.length > warns.length && <Button size="small" appearance="subtle" onClick={() => setAllWarn(true)} style={{ justifySelf: 'start' }}>Show all {b.warnings.length} warnings</Button>}
        </div>
      )}
      {!b.errors.length && !b.warnings.length && b.ok && <Text size={200} className={s.muted}>No errors or warnings.</Text>}
    </div>
  );
}

function PlayBox({ play }: { play: Play }) {
  const s = useStyles();
  const t = play.updatedAt ? when(play.updatedAt) : null;
  return (
    <div className={s.box} data-testid="play-status">
      <Text weight="semibold">Play Store</Text>
      <div className={s.kv}>
        <span className={s.muted}>Status</span><span>{playText(play)}</span>
        {play.track && <><span className={s.muted} title="Who gets it: internal testers, closed/open testing, or everyone (production)">Track</span><span>{trackText(play.track)}</span></>}
        {play.versionCode !== undefined && <><span className={s.muted}>Version code</span><span>{play.versionCode}</span></>}
        {play.releaseName && <><span className={s.muted}>Release</span><span>{flat(play.releaseName, 120)}</span></>}
        {play.updatedAt && <><span className={s.muted}>Updated</span><span title={play.updatedAt}>{t ? `${ago(t)} · ${new Date(t).toLocaleString()}` : flat(play.updatedAt, 40)}</span></>}
      </div>
    </div>
  );
}

function History({ builds, logBuild, onLog }: { builds: BuildSummary[]; logBuild: string; onLog: (b: string) => void }) {
  const s = useStyles();
  return (
    <div className={s.box} data-testid="build-history">
      <Text weight="semibold">Build history</Text>
      <table className={s.table}>
        <thead><tr><th>Version</th><th></th><th>When</th><th>Size</th><th>Problems</th><th></th></tr></thead>
        <tbody>
          {builds.map((b) => {
            const t = when(b.builtAt);
            const size = b.artifacts.filter((a) => !a.missing).reduce((n, a) => n + a.bytes, 0);
            return (
              <tr key={b.build} title={b.build}>
                <td>{versionText(b)}</td>
                <td style={{ color: ok(b) ? tokens.colorPaletteGreenForeground1 : tokens.colorPaletteRedForeground1 }}>{ok(b) ? '✓' : '✗'}</td>
                <td>{t ? ago(t) : '—'}</td>
                <td>{size ? fmtBytes(size) : '—'}</td>
                <td>{b.errorCount || b.warningCount ? `${b.errorCount} errors, ${b.warningCount} warnings` : '—'}</td>
                <td>{b.hasLog && (b.build === logBuild ? <Text size={200} className={s.muted}>log below</Text>
                  : <Button size="small" appearance="transparent" onClick={() => onLog(b.build)}>Log</Button>)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** The Gradle log: closed until asked for, then its tail (the server sends the last 512 KB), scrolled to the end. */
function GradleLog({ pkg, build, latest }: { pkg: string; build: string; latest: boolean }) {
  const s = useStyles();
  const [open, setOpen] = useState(!latest);
  const [log, setLog] = useState<{ text: string; truncated: boolean } | null>(null);
  const [err, setErr] = useState('');
  const pre = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (!open || log) return;
    let alive = true;
    void api<Response>(`/api/android/apps/${encodeURIComponent(pkg)}/builds/${encodeURIComponent(build)}/log`, { raw: true })
      .then(async (r) => { const text = await r.text(); if (alive) setLog({ text, truncated: r.headers.get('X-Log-Truncated') === '1' }); })
      .catch((e) => { if (alive) setErr((e as Error).message); });
    return () => { alive = false; };
  }, [open, pkg, build, log]);
  useEffect(() => { if (log && pre.current) pre.current.scrollTop = pre.current.scrollHeight; }, [log]);
  return (
    <div className={s.box} data-testid="gradle-log">
      <Button appearance="transparent" icon={open ? <ChevronDown16Regular /> : <ChevronRight16Regular />} onClick={() => setOpen((o) => !o)} style={{ justifySelf: 'start', padding: 0 }}
        data-testid="gradle-log-toggle">
        Gradle log · build {build}{latest ? ' (latest)' : ''}
      </Button>
      {open && (err ? <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>{err}</Text>
        : !log ? <Spinner size="tiny" />
          : <>
            {log.truncated && <Text size={200} className={s.muted}>Showing the end of the log (the last 512 KB).</Text>}
            <pre ref={pre} className={`${s.mono} ${s.log}`} data-testid="gradle-log-text">{log.text || '(empty)'}</pre>
          </>)}
    </div>
  );
}
