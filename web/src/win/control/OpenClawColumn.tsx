import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Badge, Button, Checkbox, Dropdown, Input, Link, MessageBar, MessageBarBody, MessageBarTitle, Option, Spinner, Switch, Text, Textarea, Tooltip, makeStyles, tokens,
} from '@fluentui/react-components';
import {
  BotSparkle24Color, Code20Color, DocumentEdit20Color, Gauge20Color, Open12Regular, PhoneLaptop20Color, Search16Regular, TextBulletListSquare20Color,
  ArrowExpandAll16Regular, ArrowCollapseAll16Regular, LockClosed12Regular, Eye16Regular,
} from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { BOX } from '../../lib/box';
import ApplyDialog from './ApplyDialog';
import JsonTree from './JsonTree';
import { API, type OcConfig, type OcLogs, type OcPairings, type OcStatus, type Preview } from './types';
import { suggestPatchName, childPath, containerPaths, fmtUptime, leafCount, logLevel, matchText, pairingDetails, pairingLabel, serviceDot } from './lib';
import { TEXT } from './palette';
import { Card, Code, Column, DiffView, Field, MONO, NotAvailable, StatusDot, TickCtx, errText, useResource, useUi, type Res } from './ui';

const useStyles = makeStyles({
  kv: { display: 'grid', gridTemplateColumns: 'max-content minmax(0, 1fr)', gap: '4px 12px', alignItems: 'center' },
  k: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  links: { display: 'flex', flexWrap: 'wrap', gap: '4px 14px' },
  logs: {
    margin: 0, fontFamily: MONO, fontSize: '12px', lineHeight: '1.5', padding: '6px 0', borderRadius: '6px', background: tokens.colorNeutralBackground3,
    border: `1px solid ${tokens.colorNeutralStroke2}`, overflow: 'auto', maxHeight: '460px', minHeight: '120px',
  },
  logLine: { padding: '0 10px', whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
  pair: { display: 'grid', gap: '2px', padding: '6px 8px', borderRadius: '6px', background: tokens.colorNeutralBackground2, border: `1px solid ${tokens.colorNeutralStroke3}` },
  bar: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
});

const AUTO_KEY = 'cw-control-oc-logs-live';
const LINES_KEY = 'cw-control-oc-logs-lines';
const readLS = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const writeLS = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } };

/* ---------- status ---------- */

function StatusCard({ res }: { res: Res<OcStatus> }) {
  const s = useStyles();
  const u = useUi();
  const d = res.data;
  const pinned = d?.pinnedVersion;
  const verOk = d?.version && pinned ? d.version === pinned : null;
  return (
    <Card title="Status" icon={<Gauge20Color />} hue="green" res={res as Res<unknown>} half testid="card-oc-status"
      count={d ? (d.live ? 'live' : d.installed === false ? 'not installed' : 'down') : undefined}>
      {() => !d ? null : d.installed === false ? <Text className={u.muted}>OpenClaw is not installed on {BOX}.</Text> : (
        <>
          <div className={s.kv}>
            <span className={s.k}>Gateway</span>
            <span><StatusDot dot={d.live ? 'ok' : 'bad'} label={<Text weight="semibold">{d.live ? 'Live' : d.status || 'Not answering'}</Text>} />
              {d.live && d.status && d.status !== 'live' && <Text size={200} className={u.muted}> · {d.status}</Text>}</span>
            <span className={s.k}>Up for</span><Text>{d.uptime !== null && d.uptime !== undefined ? fmtUptime(d.uptime) : '—'}</Text>
            <span className={s.k}>Version</span>
            <span style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <Text font="monospace">{d.version ?? 'unknown'}</Text>
              {pinned && (verOk === true ? <Badge appearance="tint" color="success">pinned {pinned} ✓</Badge>
                : verOk === false ? <Badge appearance="filled" color="warning">pinned is {pinned}</Badge>
                : <Badge appearance="outline" color="informative">pinned {pinned}</Badge>)}
            </span>
            <span className={s.k}>TLS {d.pinHint ? 'pin' : 'certificate'}</span>
            <span style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', minWidth: 0 }}>
              {/* A phone's pin is checked only where the server's profile names one (pinHint: its first and last 3 bytes). */}
              {d.pinHint && (
                <Tooltip relationship="description" content={d.pinFull && d.pinned
                  ? `Every byte is checked against the fingerprint recorded ${d.pinRecordedAt ? new Date(d.pinRecordedAt).toLocaleString() : ''}: ${d.pinned}`
                  : `Only the first and last 3 bytes recorded for the phone's pin are checked (${d.pinHint}); the full fingerprint is recorded the first time they match.`}>
                  {d.pinMatches === true ? <Badge appearance="tint" color="success">matches the phone's pin ✓{d.pinFull ? ' (every byte)' : ''}</Badge>
                    : d.pinMatches === false ? <Badge appearance="filled" color="danger">does NOT match the phone's pin</Badge>
                    : <Badge appearance="outline" color="informative">not checked</Badge>}
                </Tooltip>
              )}
              {d.fingerprint ? <Tooltip content={d.fingerprint} relationship="description"><Text size={200} font="monospace" className={u.muted}>{d.fingerprint.slice(0, 8)}…{d.fingerprint.slice(-8)}</Text></Tooltip>
                : !d.pinHint && <Text size={200} className={u.muted}>not read</Text>}
            </span>
          </div>
          {(d.services ?? []).length > 0 && (
            <Field label="Services">
              <div style={{ display: 'grid', gap: 2 }}>
                {d.services.map((x) => <StatusDot key={x.unit} dot={serviceDot(x.active)} label={<Text size={200}>{x.unit.replace(/\.service$/, '')} <span className={u.muted}>· {x.active}</span></Text>} />)}
              </div>
            </Field>
          )}
          <div className={s.links}>
            {d.controlUi && <Link href={d.controlUi} target="_blank" rel="noreferrer">OpenClaw Control <Open12Regular /></Link>}
            {(d.dashboards ?? []).map((x) => <Link key={x.url} href={x.url} target="_blank" rel="noreferrer">{x.name} <Open12Regular /></Link>)}
          </div>
        </>
      )}
    </Card>
  );
}

/* ---------- pairings (read-only) ---------- */

function PairingsCard({ res, controlUi }: { res: Res<OcPairings>; controlUi?: string }) {
  const s = useStyles();
  const u = useUi();
  const d = res.data;
  const total = (d?.devices?.length ?? 0) + (d?.nodes?.length ?? 0);
  const list = (title: string, items: Array<Record<string, unknown>>) => (
    <Field label={`${title} (${items.length})`}>
      {items.length === 0 ? <Text size={200} className={u.muted}>None waiting.</Text> : (
        <div style={{ display: 'grid', gap: 6 }}>
          {items.map((x, i) => (
            <div key={i} className={s.pair}>
              <Text weight="semibold">{pairingLabel(x)}</Text>
              {pairingDetails(x).map(([k, v]) => <Text key={k} size={200} className={u.muted}>{k}: {v}</Text>)}
            </div>
          ))}
        </div>
      )}
    </Field>
  );
  return (
    <Card title="Pending pairings" icon={<PhoneLaptop20Color />} hue="berry" res={res as Res<unknown>} half testid="card-oc-pairings"
      count={d && d.available !== false ? total : undefined}>
      {() => !d ? null : d.available === false ? <NotAvailable text={d.reason || 'Pairings are not readable right now.'} /> : (
        <>
          {list('Devices', d.devices ?? [])}
          {list('Nodes', d.nodes ?? [])}
          <Text size={200} className={u.muted}>
            Read-only. Approve or reject pairings in OpenClaw Control{controlUi ? <>: <Link href={controlUi} target="_blank" rel="noreferrer">open it <Open12Regular /></Link></> : '.'}
          </Text>
        </>
      )}
    </Card>
  );
}

/* ---------- config viewer ---------- */

function ConfigCard({ res }: { res: Res<OcConfig> }) {
  const u = useUi();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const cfg = res.data?.config;
  // Top level open by default, once per loaded config.
  const firstOpen = useRef(false);
  useEffect(() => {
    if (cfg && !firstOpen.current && typeof cfg === 'object') { firstOpen.current = true; setOpen(new Set(['', ...Object.keys(cfg as object).map((k) => childPath('', k))])); }
  }, [cfg]);
  const toggle = (p: string) => setOpen((o) => { const n = new Set(o); if (n.has(p)) n.delete(p); else n.add(p); return n; });
  const secrets = res.data?.secretPaths?.length ?? 0;
  const leaves = useMemo(() => (cfg === undefined ? 0 : leafCount(cfg)), [cfg]);
  return (
    <Card title="Config" icon={<Code20Color />} hue="royalBlue" res={res as Res<unknown>} half testid="card-oc-config"
      count={res.data?.available ? `${leaves} values` : undefined}
      actions={res.data?.available ? (
        <>
          <Tooltip content="Open everything" relationship="label"><Button size="small" appearance="subtle" icon={<ArrowExpandAll16Regular />} onClick={() => setOpen(containerPaths(cfg))} /></Tooltip>
          <Tooltip content="Close everything" relationship="label"><Button size="small" appearance="subtle" icon={<ArrowCollapseAll16Regular />} onClick={() => setOpen(new Set())} /></Tooltip>
        </>
      ) : undefined}>
      {() => !res.data ? null : !res.data.available ? <NotAvailable text={res.data.reason || 'The OpenClaw config is not readable right now.'} /> : (
        <>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <Input size="small" style={{ flex: 1, minWidth: 180 }} contentBefore={<Search16Regular />} placeholder="Search keys and values" value={q} onChange={(_, d) => setQ(d.value)} aria-label="Search the config" />
            <Tooltip content={`Secret values (keys, tokens, passwords) are replaced by •••• on ${BOX} before the config reaches this page.`} relationship="description">
              <Badge appearance="tint" color="informative" icon={<LockClosed12Regular />}>{secrets} secret{secrets === 1 ? '' : 's'} hidden</Badge>
            </Tooltip>
          </div>
          <div style={{ maxHeight: 520, overflow: 'auto' }}><JsonTree value={cfg} query={q} open={open} onToggle={toggle} /></div>
          <Text size={200} className={u.muted}>Read-only view. To change something, write a patch in the editor and preview it.</Text>
        </>
      )}
    </Card>
  );
}

/* ---------- config patch editor ---------- */

function PatchCard({ missing, onApplied, patchesFolder }: { missing: boolean; onApplied: () => void; patchesFolder: string | null }) {
  const u = useUi();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [pv, setPv] = useState<(Preview & { patch: string; saveAsSent: string }) | null>(null);
  const [confirm, setConfirm] = useState(false);
  // Saved to the server's patches folder after it applies (the owner's git practice), when its profile names one
  // (patchesFolder): named from the patch unless they name it.
  const [save, setSave] = useState(true);
  const [name, setName] = useState('');
  const saveAs = save && patchesFolder ? (name.trim() || suggestPatchName(text)) : '';
  const stale = !!pv && (pv.patch !== text || pv.saveAsSent !== saveAs);
  const canApply = !!pv && pv.ok === true && !!pv.token && !stale;
  const preview = async () => {
    setBusy(true); setErr(''); setPv(null);
    try {
      const r = await api<Preview>(`${API.openclaw}/config/preview`, { body: { patch: text, saveAs } });
      if (!r || typeof r !== 'object') throw new Error('The server sent no preview.');
      setPv({ ...r, patch: text, saveAsSent: saveAs });
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <>
      <Card title="Change config" icon={<DocumentEdit20Color />} hue="darkOrange" half testid="card-oc-patch">
        {missing ? <NotAvailable /> : (
          <>
            <Text size={200} className={u.muted}>
              Write only the keys to change, as JSON5. Preview runs OpenClaw's own dry run; nothing changes until you press Apply.
            </Text>
            <Textarea value={text} onChange={(_, d) => setText(d.value)} resize="vertical" spellCheck={false} aria-label="Config patch (JSON5)"
              placeholder={'{\n  // only what should change, e.g.\n  // section: { setting: "new value" }\n}'}
              textarea={{ style: { fontFamily: MONO, fontSize: 13, minHeight: 170 } }} />
            {patchesFolder && (
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <Checkbox checked={save} onChange={(_, d) => setSave(!!d.checked)} label={`After it applies, save it in ${patchesFolder} as NN-`} data-testid="patch-save" />
                <Input size="small" value={name} onChange={(_, d) => setName(d.value)} disabled={!save} placeholder={suggestPatchName(text)} aria-label="Patch file name" style={{ width: 220 }} />
                <Text size={200} className={u.muted}>.json5</Text>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <Button appearance={canApply ? 'secondary' : 'primary'} icon={busy ? <Spinner size="extra-tiny" /> : <Eye16Regular />} disabled={!text.trim() || busy} onClick={() => void preview()} data-testid="patch-preview">
                Preview (dry run)
              </Button>
              <Tooltip content={canApply ? 'Apply exactly the previewed change (you confirm once more)' : 'Preview first; Apply unlocks after a dry run that passes'} relationship="description">
                <Button appearance={canApply ? 'primary' : 'secondary'} disabled={!canApply} onClick={() => setConfirm(true)} data-testid="patch-apply">Apply…</Button>
              </Tooltip>
              {(text || pv) && <Button appearance="subtle" onClick={() => { setText(''); setPv(null); setErr(''); }}>Clear</Button>}
            </div>
            {err && <MessageBar intent="error" layout="multiline"><MessageBarBody><MessageBarTitle>Preview failed</MessageBarTitle>{err}</MessageBarBody></MessageBar>}
            {pv && (
              <>
                {stale && <MessageBar intent="warning" layout="multiline"><MessageBarBody>The patch changed after this preview. Preview again to apply it.</MessageBarBody></MessageBar>}
                <MessageBar intent={pv.ok ? 'success' : 'error'} layout="multiline">
                  <MessageBarBody data-testid="patch-result"><MessageBarTitle>{pv.ok ? 'Dry run passed' : 'Dry run failed'}</MessageBarTitle>{pv.effect ?? (pv.ok ? 'OpenClaw accepts this change.' : 'OpenClaw refused this change; nothing can be applied.')}</MessageBarBody>
                </MessageBar>
                {pv.diff !== undefined && (pv.diff.trim() ? <DiffView diff={pv.diff} maxHeight={320} /> : <Text size={200} className={u.muted}>No difference: this would change nothing.</Text>)}
                {pv.dryRunOutput !== undefined && <Field label="OpenClaw dry-run output"><Code maxHeight={220}>{pv.dryRunOutput.trim() || '(no output)'}</Code></Field>}
              </>
            )}
          </>
        )}
      </Card>
      {confirm && pv && (
        <ApplyDialog title="Apply this OpenClaw config change" ready={pv} applyUrl={`${API.openclaw}/config/apply`} applyLabel="Apply to OpenClaw"
          onClose={(applied) => { setConfirm(false); if (applied) { setPv(null); onApplied(); } }} />
      )}
    </>
  );
}

/* ---------- logs ---------- */

function LogsCard() {
  const s = useStyles();
  const u = useUi();
  const [live, setLive] = useState(() => readLS(AUTO_KEY, '0') === '1');
  const [lines, setLines] = useState(() => readLS(LINES_KEY, '200'));
  const [q, setQ] = useState('');
  const res = useResource<OcLogs>(`${API.openclaw}/logs?lines=${encodeURIComponent(lines)}`, { every: live ? 10_000 : undefined });
  const box = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  const all = res.data?.lines ?? [];
  const shown = q.trim() ? all.filter((l) => matchText(q, l)) : all;
  // Follow the end like `tail -f`, unless the owner scrolled up to read.
  useLayoutEffect(() => { const el = box.current; if (el && atEnd.current) el.scrollTop = el.scrollHeight; }, [shown.length, res.at]);
  const color = (l: string) => { const v = logLevel(l); return v === 'error' ? TEXT.error : v === 'warn' ? TEXT.warn : v === 'debug' ? TEXT.muted : undefined; };
  return (
    <Card title="Logs" icon={<TextBulletListSquare20Color />} hue="steel" res={res as Res<unknown>} testid="card-oc-logs"
      count={res.data?.available ? `${all.length} lines` : undefined}
      actions={
        <span className={s.bar}>
          <Switch checked={live} label="Live" onChange={(_, d) => { setLive(d.checked); writeLS(AUTO_KEY, d.checked ? '1' : '0'); }} aria-label="Refresh the log every 10 seconds" />
          <Dropdown size="small" value={`${lines} lines`} selectedOptions={[lines]} style={{ minWidth: 110 }} aria-label="Lines"
            onOptionSelect={(_, d) => { if (d.optionValue) { setLines(d.optionValue); writeLS(LINES_KEY, d.optionValue); } }}>
            {['100', '200', '500', '1000'].map((n) => <Option key={n} value={n}>{`${n} lines`}</Option>)}
          </Dropdown>
        </span>
      }>
      {() => !res.data ? null : res.data.available === false ? <NotAvailable text={res.data.reason || 'The OpenClaw log is not readable right now.'} /> : (
        <>
          <Input size="small" contentBefore={<Search16Regular />} placeholder="Filter lines" value={q} onChange={(_, d) => setQ(d.value)} aria-label="Filter log lines" />
          <pre ref={box} className={s.logs} data-testid="oc-logs"
            onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
            {shown.length === 0 ? <div className={s.logLine} style={{ color: TEXT.muted }}>{all.length ? 'No line matches.' : '(empty)'}</div>
              : shown.map((l, i) => <div key={i} className={s.logLine} style={{ color: color(l) }}>{l || ' '}</div>)}
          </pre>
          <Text size={200} className={u.muted}>{live ? 'Live: refreshes every 10 seconds.' : 'Paused: use the refresh button.'} Secrets are masked by CodeWorks before they reach the page.</Text>
        </>
      )}
    </Card>
  );
}

/* ---------- column ---------- */

function Cards({ onChanged, refresh }: { onChanged: () => void; refresh: () => void }) {
  const status = useResource<OcStatus>(`${API.openclaw}/status`, { every: 30_000 });
  const pairings = useResource<OcPairings>(`${API.openclaw}/pairings`, { every: 30_000 });
  const config = useResource<OcConfig>(`${API.openclaw}/config`);
  const d = status.data;
  const summary = !d ? (status.state === 'missing' ? 'Not available yet' : '')
    : d.installed === false ? 'Not installed'
    : [d.live ? 'Live' : `Down${d.status ? ` (${d.status})` : ''}`, d.uptime ? `up ${fmtUptime(d.uptime)}` : null, d.version ? `v${d.version}` : null,
      d.pinMatches === false ? 'TLS pin MISMATCH' : null].filter(Boolean).join(' · ');
  return (
    <Column title="OpenClaw" icon={<BotSparkle24Color />} hue="cranberry" testid="col-openclaw" summary={summary || 'Gateway status, config, pairings and logs'}
      onRefresh={refresh} busy={[status, pairings, config].some((r) => r.busy)}>
      <StatusCard res={status} />
      <PairingsCard res={pairings} controlUi={d?.controlUi} />
      <ConfigCard res={config} />
      <PatchCard missing={config.state === 'missing'} onApplied={onChanged} patchesFolder={d?.patchesFolder ?? null} />
      <LogsCard />
    </Column>
  );
}

/** OPENCLAW column. OpenClaw settings change only through the patch editor's preview + Apply. */
export default function OpenClawColumn() {
  const outer = useContext(TickCtx);
  const [tick, setTick] = useState(0);
  const bump = () => setTick((t) => t + 1);
  return (
    <TickCtx.Provider value={outer * 1000 + tick}>
      <Cards onChanged={bump} refresh={bump} />
    </TickCtx.Provider>
  );
}
