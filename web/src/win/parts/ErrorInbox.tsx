import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Dropdown, Option, Spinner, Tab, TabList, Text, Tooltip, makeStyles, mergeClasses, tokens } from '@fluentui/react-components';
import { Wrench20Regular, Checkmark20Regular, EyeOff20Regular, ArrowUndo20Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import type { SessionView } from '../../lib/types';
import { putInMessageBox } from './messageBox';
import { ago } from './actions';
import { buildFixPrompt, SOURCE_LABEL, type ErrorDetail } from './errorPrompt';
import { Slot } from '../../features/Slot';
import { useSlotProject } from './slotProject';

/** Error inbox window: errors from the owner's sites, MariaDB, the Browser window and failed tests/builds. */

type Row = Omit<ErrorDetail, 'samples' | 'code'>;
const SOURCE_COLOR: Record<string, 'danger' | 'warning' | 'brand' | 'informative' | 'important' | 'subtle'> = {
  php: 'brand',
  apache: 'informative',
  mysql: 'warning',
  browser: 'important',
  test: 'danger',
  build: 'danger',
  security: 'danger',
};

const useStyles = makeStyles({
  wrap: { display: 'grid', gridTemplateRows: 'auto 1fr', height: '100%', minHeight: 0 },
  bar: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', padding: '6px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  body: { display: 'grid', gridTemplateColumns: 'minmax(260px, 2fr) 3fr', minHeight: 0 },
  list: { overflowY: 'auto', borderRight: `1px solid ${tokens.colorNeutralStroke2}` },
  row: { display: 'grid', gap: '2px', padding: '8px 10px', borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, cursor: 'pointer', ':hover': { background: tokens.colorSubtleBackgroundHover } },
  on: { background: tokens.colorSubtleBackgroundSelected, ':hover': { background: tokens.colorSubtleBackgroundSelected } },
  meta: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap', fontSize: tokens.fontSizeBase100, color: tokens.colorNeutralForeground3 },
  msg: { fontSize: tokens.fontSizeBase200, display: '-webkit-box', WebkitLineClamp: '2', WebkitBoxOrient: 'vertical', overflow: 'hidden', wordBreak: 'break-word' },
  detail: { overflowY: 'auto', padding: '10px 14px', display: 'grid', gap: '10px', alignContent: 'start' },
  code: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, background: tokens.colorNeutralBackground3, borderRadius: '6px', padding: '6px 0', overflowX: 'auto' },
  codeLine: { display: 'flex', whiteSpace: 'pre', padding: '0 10px' },
  hit: { background: 'rgba(220,38,38,.18)' },
  num: { color: tokens.colorNeutralForeground3, width: '44px', flexShrink: 0, textAlign: 'right', paddingRight: '12px', userSelect: 'none' },
  sample: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100, whiteSpace: 'pre-wrap', wordBreak: 'break-all', background: tokens.colorNeutralBackground3, borderRadius: '6px', padding: '6px 8px' },
  actions: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' },
});

export default function ErrorInbox({ session }: { session: SessionView }) {
  const s = useStyles();
  const version = useApp((a) => a.errorsVersion);
  const sessions = useApp((a) => a.sessions);
  const [status, setStatus] = useState<'open' | 'fixed' | 'ignored' | 'all'>('open');
  const [source, setSource] = useState('');
  const [project, setProject] = useState('');
  const [data, setData] = useState<{ items: Row[]; projects: string[]; counts: Record<string, number> } | null>(null);
  const [pick, setPick] = useState<number | null>(null);
  const [detail, setDetail] = useState<ErrorDetail | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [target, setTarget] = useState(session.id);
  const sessionProject = useSlotProject(session);

  useEffect(() => {
    let alive = true;
    const q = new URLSearchParams({ status, ...(source ? { source } : {}), ...(project ? { project } : {}) });
    api<{ items: Row[]; projects: string[]; counts: Record<string, number> }>(`/api/errors?${q}`).then((r) => { if (alive) setData(r); }).catch((e) => alive && setNote({ ok: false, text: (e as Error).message }));
    return () => { alive = false; };
  }, [status, source, project, version]);
  useEffect(() => { if (data && !data.items.some((r) => r.id === pick)) setPick(data.items[0]?.id ?? null); }, [data]);
  useEffect(() => {
    let alive = true;
    if (pick === null) { setDetail(null); return; }
    api<ErrorDetail>(`/api/errors/${pick}`).then((d) => { if (alive) setDetail(d); }).catch(() => alive && setDetail(null));
    return () => { alive = false; };
  }, [pick, version]);

  // Where "Fix with Claude" goes: this worksheet's session, or a running session in the error's project.
  const hosted = useMemo(() => sessions.filter((x) => x.tmux && x.status !== 'done'), [sessions]);
  useEffect(() => {
    if (!detail) return;
    const here = hosted.find((x) => x.id === session.id);
    const same = hosted.find((x) => x.project === detail.project);
    setTarget(here && (here.project === detail.project || !same) ? here.id : (same ?? here ?? hosted[0])?.id ?? session.id);
  }, [detail?.id]);

  const setErrStatus = async (st: 'open' | 'fixed' | 'ignored') => {
    if (!detail) return;
    try { await api(`/api/errors/${detail.id}/status`, { body: { status: st } }); setNote({ ok: true, text: st === 'fixed' ? 'Marked fixed. If it happens again it comes back as "came back".' : st === 'ignored' ? 'Ignored: it keeps counting quietly.' : 'Back in the open list.' }); }
    catch (e) { setNote({ ok: false, text: (e as Error).message }); }
  };
  const fix = async () => {
    if (!detail) return;
    const to = hosted.find((x) => x.id === target);
    if (!to) { setNote({ ok: false, text: 'Pick a session that is running in CodeWorks.' }); return; }
    if (to.status === 'needs_input') { setNote({ ok: false, text: `${to.name || to.project} is waiting for your answer. Answer it first, then send this.` }); return; }
    try {
      const where = await putInMessageBox(to, buildFixPrompt(detail));
      setNote({ ok: true, text: where === 'conversation' ? `In ${to.id === session.id ? 'this' : `${to.name || to.project}'s`} message box. Add anything you want and press Send.`
        : where === 'other-tab' ? `In ${to.name || to.project}'s message box: switch to its tab and press Send.`
        : `Typed into ${to.name || to.project}'s input line in its terminal (not sent). Press Enter there to send.` });
    } catch (e) { setNote({ ok: false, text: (e as Error).message }); }
  };

  const items = data?.items ?? [];
  return (
    <div className={s.wrap} data-testid="error-inbox">
      <div className={s.bar}>
        <TabList size="small" selectedValue={status} onTabSelect={(_, d) => setStatus(d.value as typeof status)}>
          <Tab value="open">Open{data?.counts.open ? ` (${data.counts.open})` : ''}</Tab>
          <Tab value="fixed">Fixed</Tab>
          <Tab value="ignored">Ignored</Tab>
          <Tab value="all">All</Tab>
        </TabList>
        <Dropdown size="small" aria-label="Where from" value={source ? SOURCE_LABEL[source] : 'Everywhere'} selectedOptions={[source]} onOptionSelect={(_, d) => setSource(d.optionValue ?? '')} style={{ minWidth: 150 }}>
          <Option value="">Everywhere</Option>
          {Object.entries(SOURCE_LABEL).map(([k, v]) => <Option key={k} value={k}>{v}</Option>)}
        </Dropdown>
        <Dropdown size="small" aria-label="Project" value={project || 'All projects'} selectedOptions={[project]} onOptionSelect={(_, d) => setProject(d.optionValue ?? '')} style={{ minWidth: 150 }}>
          <Option value="">All projects</Option>
          {(data?.projects ?? []).map((p) => <Option key={p} value={p}>{p || '(none)'}</Option>)}
        </Dropdown>
        <Slot name="errors.button" props={{ session, project: sessionProject }} />
      </div>
      <div className={s.body}>
        <div className={s.list} role={items.length ? 'listbox' : 'group'} aria-label="Errors">
          {data === null && <div style={{ padding: 12 }}><Spinner size="tiny" /></div>}
          {data && !items.length && <Text size={200} style={{ display: 'block', padding: 12, color: tokens.colorNeutralForeground3 }}>{status === 'open' ? 'No open errors. New ones show up here as they happen.' : 'Nothing here.'}</Text>}
          {items.map((r) => (
            <div key={r.id} role="option" aria-selected={r.id === pick} data-testid="error-row" className={mergeClasses(s.row, r.id === pick && s.on)} onClick={() => setPick(r.id)}>
              <div className={s.meta}>
                <Badge size="small" appearance="tint" color={SOURCE_COLOR[r.source] ?? 'subtle'}>{SOURCE_LABEL[r.source] ?? r.source}</Badge>
                {r.came_back ? <Badge size="small" appearance="filled" color="danger" className="cw-flash-soft">came back</Badge> : null}
                {r.count > 1 && <Badge size="small" appearance="outline">×{r.count}</Badge>}
                <span>{r.project}</span><span>·</span><span>{ago(r.last_seen)}</span>
              </div>
              <div className={s.msg}>{r.message}</div>
              {r.file && <div className={s.meta}>{r.file.split('/').slice(-2).join('/')}{r.line ? `:${r.line}` : ''}</div>}
            </div>
          ))}
        </div>
        <div className={s.detail}>
          {!detail ? <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{items.length ? 'Pick an error to see it.' : ''}</Text> : <>
            <div className={s.meta} style={{ fontSize: tokens.fontSizeBase200 }}>
              <Badge appearance="tint" color={SOURCE_COLOR[detail.source] ?? 'subtle'}>{SOURCE_LABEL[detail.source] ?? detail.source}</Badge>
              <span>{detail.project}</span><span>·</span><span>{detail.count} time{detail.count === 1 ? '' : 's'}</span><span>·</span>
              <Tooltip content={`First ${new Date(detail.first_seen).toLocaleString()} · last ${new Date(detail.last_seen).toLocaleString()}`} relationship="description"><span>last {ago(detail.last_seen)}</span></Tooltip>
              {detail.status !== 'open' && <Badge appearance="outline">{detail.status}</Badge>}
            </div>
            <Text weight="semibold" style={{ wordBreak: 'break-word' }} data-testid="error-message">{detail.message}</Text>
            {detail.file && <Text size={200} style={{ fontFamily: tokens.fontFamilyMonospace }}>{detail.file}{detail.line ? `:${detail.line}` : ''}</Text>}
            {detail.url && <Text size={200}>Page: <span style={{ fontFamily: tokens.fontFamilyMonospace }}>{detail.url}</span></Text>}
            {detail.code && (
              <div className={s.code} data-testid="error-code">
                {detail.code.lines.map((l, i) => { const n = detail.code!.start + i; return <div key={n} className={mergeClasses(s.codeLine, n === detail.line && s.hit)}><span className={s.num}>{n}</span><span>{l}</span></div>; })}
              </div>
            )}
            <div className={s.actions}>
              <Button appearance="primary" icon={<Wrench20Regular />} onClick={() => void fix()} data-testid="fix-with-claude">Fix with Claude</Button>
              <Dropdown size="small" aria-label="Session to send it to" value={(() => { const x = hosted.find((y) => y.id === target); return x ? `${x.name || x.tmux} · ${x.project}` : 'No session running'; })()}
                selectedOptions={[target]} onOptionSelect={(_, d) => d.optionValue && setTarget(d.optionValue)} style={{ minWidth: 200 }}>
                {hosted.map((x) => <Option key={x.id} value={x.id} text={`${x.name || x.tmux} · ${x.project}`}>{`${x.name || x.tmux} · ${x.project}${x.id === session.id ? ' (this worksheet)' : ''}`}</Option>)}
              </Dropdown>
              <span style={{ flex: 1 }} />
              {detail.status !== 'fixed' && <Button icon={<Checkmark20Regular />} onClick={() => void setErrStatus('fixed')}>Mark fixed</Button>}
              {detail.status !== 'ignored' && <Button icon={<EyeOff20Regular />} onClick={() => void setErrStatus('ignored')}>Ignore</Button>}
              {detail.status !== 'open' && <Button icon={<ArrowUndo20Regular />} onClick={() => void setErrStatus('open')}>Reopen</Button>}
            </div>
            {note && <Text size={200} style={{ color: note.ok ? tokens.colorPaletteGreenForeground1 : tokens.colorPaletteRedForeground1 }}>{note.text}</Text>}
            {detail.samples.length > 0 && <>
              <Text size={200} weight="semibold">Latest occurrences</Text>
              {detail.samples.slice().reverse().map((x, i) => <div key={i} className={s.sample}><span style={{ color: tokens.colorNeutralForeground3 }}>{new Date(x.at).toLocaleString()}</span>{'\n'}{x.text}</div>)}
            </>}
          </>}
        </div>
      </div>
    </div>
  );
}
