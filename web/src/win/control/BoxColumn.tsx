import { useContext, useState, type ReactNode } from 'react';
import { Badge, Button, Input, MessageBar, MessageBarBody, ProgressBar, Text, Tooltip, makeStyles, tokens } from '@fluentui/react-components';
import {
  ArrowClockwise16Regular, ArrowSync16Regular, CalendarClock20Color, Camera16Regular, Certificate20Color, DataArea20Color, Database20Color, Globe20Color, History20Color,
  Laptop24Color, Search16Regular, ShieldCheckmark20Color, WrenchScrewdriver20Color,
} from '@fluentui/react-icons';
import ApplyDialog from './ApplyDialog';
import { BOX, BOX_CAP } from '../../lib/box';
import { API, type BoxOverview, type BoxService } from './types';
import {
  barColor, certTone, fmtAgo, fmtBytes, fmtLoad, fmtUptime, fmtWhen, loadTone, matchText, parseWhen, serviceDot, snapshotRemoveCommand, snapshotTone, usageTone,
} from './lib';
import { hue, type Hue } from './palette';
import { Card, Code, Column, CopyButton, MONO, NotAvailable, StatusDot, TickCtx, useResource, useUi, type Res } from './ui';

const useStyles = makeStyles({
  tiles: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))', gap: '10px' },
  tile: { borderRadius: '8px', padding: '10px 12px', display: 'grid', gap: '4px', alignContent: 'start', minWidth: 0, borderLeft: '4px solid transparent' },
  big: { fontSize: tokens.fontSizeBase600, fontWeight: tokens.fontWeightBold, lineHeight: tokens.lineHeightBase600 },
  list: { display: 'grid', gap: '2px' },
  line: {
    display: 'grid', alignItems: 'center', gap: '10px', padding: '5px 6px', borderRadius: '6px', minWidth: 0,
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, ':hover': { background: tokens.colorSubtleBackgroundHover },
  },
  services: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 380px), 1fr))', gap: '0 14px' },
  mono: { fontFamily: MONO, fontSize: '12.5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
});

function Tile({ h, title, value, children }: { h: Hue; title: string; value: ReactNode; children?: ReactNode }) {
  const s = useStyles();
  const c = hue(h);
  return (
    <div className={s.tile} style={{ background: c.soft, color: c.fg, borderLeftColor: c.accent }}>
      <Text size={200} weight="semibold" style={{ color: c.fg, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{title}</Text>
      <span className={s.big} style={{ color: c.fg }}>{value}</span>
      {children}
    </div>
  );
}

function OverviewCard({ res }: { res: Res<BoxOverview> }) {
  const s = useStyles();
  const d = res.data;
  return (
    <Card title="Overview" icon={<DataArea20Color />} hue="blue" res={res as Res<unknown>} testid="card-box-overview">
      {() => {
        if (!d) return null;
        const memPct = d.mem?.total ? (d.mem.used / d.mem.total) * 100 : 0;
        const l1 = d.load?.[0] ?? 0;
        const cores = d.cpu?.cores ?? 0;
        const tone = loadTone(l1, cores);
        return (
          <div className={s.tiles}>
            <Tile h="blue" title="Host" value={d.host || '—'}>
              <Text style={{ color: hue('blue').fg }}>{d.os}</Text>
              <Text size={200} style={{ color: hue('blue').fg }}>up {fmtUptime(d.uptime)}</Text>
            </Tile>
            <Tile h="teal" title="CPU load (1 · 5 · 15 min)" value={fmtLoad(d.load)}>
              <ProgressBar value={Math.min(1, cores ? l1 / cores : 0)} color={barColor(tone)} thickness="large" aria-label="Load per core" />
              <Text size={200} style={{ color: hue('teal').fg }} title={d.cpu?.model}>{cores} cores · {d.cpu?.model ?? ''}</Text>
            </Tile>
            <Tile h="grape" title="Memory" value={`${Math.round(memPct)}%`}>
              <ProgressBar value={memPct / 100} color={barColor(usageTone(memPct, 80, 92))} thickness="large" aria-label="Memory used" />
              <Text size={200} style={{ color: hue('grape').fg }}>{fmtBytes(d.mem?.used)} used of {fmtBytes(d.mem?.total)} · {fmtBytes(d.mem?.avail)} available</Text>
            </Tile>
          </div>
        );
      }}
    </Card>
  );
}

function DisksCard({ res }: { res: Res<BoxOverview> }) {
  const s = useStyles();
  const u = useUi();
  const disks = res.data?.disks ?? [];
  return (
    <Card title="Disks" icon={<Database20Color />} hue="teal" res={res as Res<unknown>} half testid="card-box-disks" count={res.data ? disks.length : undefined}>
      {() => (
        <div className={s.list}>
          {disks.length === 0 && <Text className={u.muted}>No disks reported.</Text>}
          {disks.map((x) => (
            <div key={x.mount} className={s.line} style={{ gridTemplateColumns: 'minmax(90px, 0.6fr) minmax(0, 1fr) 190px' }}>
              <div style={{ minWidth: 0 }}>
                <Text weight="semibold" className={u.trunc} style={{ display: 'block' }} title={x.mount}>{x.mount}</Text>
                <Text size={200} className={u.muted}>{x.fs}</Text>
              </div>
              <ProgressBar value={Math.min(1, (x.pct ?? 0) / 100)} color={barColor(usageTone(x.pct ?? 0, 80, 90))} thickness="large" aria-label={`${x.mount} used`} />
              <Text size={200} style={{ whiteSpace: 'nowrap', textAlign: 'right' }}><b>{Math.round(x.pct ?? 0)}%</b> <span className={u.muted}>· {fmtBytes(x.used)} of {fmtBytes(x.size)}</span></Text>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function SnapshotsCard({ res, onChanged }: { res: Res<BoxOverview>; onChanged: () => void }) {
  const s = useStyles();
  const u = useUi();
  const [take, setTake] = useState(false);
  const snap = res.data?.snapshots;
  const items = [...(snap?.items ?? [])].sort((a, b) => (parseWhen(b.createdAt) ?? 0) - (parseWhen(a.createdAt) ?? 0));
  const full = items.filter((x) => x.pct >= 70);
  return (
    <>
      <Card title="Snapshots" icon={<History20Color />} hue="purple" res={res as Res<unknown>} half testid="card-box-snapshots"
        count={snap?.available ? items.length : undefined}
        actions={<Button size="small" icon={<Camera16Regular />} disabled={!snap?.available} onClick={() => setTake(true)} data-testid="snapshot-take">Take snapshot now</Button>}>
        {() => !snap ? <NotAvailable /> : !snap.available ? <NotAvailable text={snap.reason || 'Snapshots are not readable right now.'} /> : (
          <>
            {snap.warning && <MessageBar intent="warning" layout="multiline"><MessageBarBody>{snap.warning}</MessageBarBody></MessageBar>}
            {!snap.warning && full.length > 0 && (
              <MessageBar intent={full.some((x) => x.pct >= 80) ? 'error' : 'warning'} layout="multiline">
                <MessageBarBody>{full.map((x) => `${x.name} is ${Math.round(x.pct)}% full`).join('; ')}. A snapshot that reaches 100% can't be rolled back to; the snapshot script's -L size may need raising.</MessageBarBody>
              </MessageBar>
            )}
            <div className={s.list}>
              {items.length === 0 && <Text className={u.muted}>No snapshots right now.</Text>}
              {items.map((x) => {
                const cmd = snapshotRemoveCommand(x.name, x.vg);
                const at = parseWhen(x.createdAt);
                return (
                  <div key={x.name} className={s.line} style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(80px, 0.8fr) auto' }} data-testid={`snapshot-${x.name}`}>
                    <div style={{ minWidth: 0 }}>
                      <Text weight="semibold" font="monospace" className={u.trunc} style={{ display: 'block' }}>{x.name}</Text>
                      <Text size={200} className={u.muted} title={at ? new Date(at).toLocaleString() : undefined}>{at ? `${fmtAgo(at)} · ${fmtWhen(at)}` : String(x.createdAt ?? '')} · {fmtBytes(x.size)}</Text>
                    </div>
                    <div style={{ display: 'grid', gap: 2 }}>
                      <ProgressBar value={Math.min(1, (x.pct ?? 0) / 100)} color={barColor(snapshotTone(x.pct ?? 0))} thickness="large" aria-label={`${x.name} fill`} />
                      <Text size={200}><b>{(x.pct ?? 0).toFixed(x.pct < 10 ? 1 : 0)}%</b> <span className={u.muted}>full</span></Text>
                    </div>
                    {cmd && <CopyButton text={cmd} label="Copy remove command" title={`Copies "${cmd}" for you to run in a terminal. Nothing is removed from here.`} testid={`copy-remove-${x.name}`} />}
                  </div>
                );
              })}
            </div>
            <Text size={200} className={u.muted}>Snapshots cover the root filesystem only; other filesystems are not in them.</Text>
          </>
        )}
      </Card>
      {take && (
        <ApplyDialog title={`Take a snapshot of ${BOX}`} applyLabel="Take snapshot"
          preview={{ url: `${API.box}/snapshot/preview`, body: {} }} applyUrl={`${API.box}/snapshot/apply`}
          onClose={(applied) => { setTake(false); if (applied) onChanged(); }} />
      )}
    </>
  );
}

function ServicesCard({ res, onChanged }: { res: Res<BoxOverview>; onChanged: () => void }) {
  const s = useStyles();
  const u = useUi();
  const [q, setQ] = useState('');
  const [restart, setRestart] = useState<{ svc: BoxService; action: 'restart' | 'reload' } | null>(null);
  const all = res.data?.services ?? [];
  const rank = (x: BoxService) => ({ bad: 0, busy: 1, ok: 2, off: 3 })[serviceDot(x.active)];
  const shown = all.filter((x) => matchText(q, x.unit, x.description, x.active, x.sub)).sort((a, b) => rank(a) - rank(b) || a.unit.localeCompare(b.unit));
  const failed = all.filter((x) => serviceDot(x.active) === 'bad').length;
  return (
    <>
      <Card title="Services" icon={<WrenchScrewdriver20Color />} hue="green" res={res as Res<unknown>} testid="card-box-services"
        count={res.data ? (failed ? `${failed} failed of ${all.length}` : all.length) : undefined}>
        {() => (
          <>
            {all.length > 10 && <Input size="small" contentBefore={<Search16Regular />} placeholder="Filter services" value={q} onChange={(_, d) => setQ(d.value)} aria-label="Filter services" />}
            {all.length === 0 && <Text className={u.muted}>No services reported.</Text>}
            <div className={s.services}>
              {shown.map((x) => {
                const since = parseWhen(x.since);
                return (
                  <div key={x.unit} className={s.line} style={{ gridTemplateColumns: 'minmax(0, 1fr) auto' }} data-testid={`service-${x.unit}`}>
                    <div style={{ minWidth: 0 }}>
                      <StatusDot dot={serviceDot(x.active)} label={<Text weight="semibold">{x.unit.replace(/\.service$/, '')}</Text>} title={x.unit} />
                      <Text size={200} className={u.muted} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={x.description}>
                        {x.active}{x.sub ? ` (${x.sub})` : ''}{since ? ` · since ${fmtAgo(since).replace(/ ago$/, '')}` : ''}{x.description ? ` · ${x.description}` : ''}
                      </Text>
                    </div>
                    {(x.restartable || x.reloadable) && (
                      <div style={{ display: 'flex', gap: 2 }}>
                        {x.reloadable && (
                          <Tooltip content={`Reload ${x.unit}: re-read its configuration without stopping (sites stay up; config checked first)`} relationship="description">
                            <Button size="small" appearance="subtle" icon={<ArrowSync16Regular />} onClick={() => setRestart({ svc: x, action: 'reload' })} aria-label={`Reload ${x.unit}`}>Reload</Button>
                          </Tooltip>
                        )}
                        {x.restartable && (
                          <Tooltip content={`Restart ${x.unit} (you see the exact command and confirm first)`} relationship="description">
                            <Button size="small" appearance="subtle" icon={<ArrowClockwise16Regular />} onClick={() => setRestart({ svc: x, action: 'restart' })} aria-label={`Restart ${x.unit}`}>Restart</Button>
                          </Tooltip>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </Card>
      {restart && (
        <ApplyDialog title={`${restart.action === 'reload' ? 'Reload' : 'Restart'} ${restart.svc.unit}`} applyLabel={restart.action === 'reload' ? 'Reload' : 'Restart'} danger={restart.action === 'restart'}
          preview={{ url: `${API.box}/service/preview`, body: { unit: restart.svc.unit, action: restart.action } }} applyUrl={`${API.box}/service/apply`}
          onClose={(applied) => { setRestart(null); if (applied) onChanged(); }} />
      )}
    </>
  );
}

function TailscaleCard({ res }: { res: Res<BoxOverview> }) {
  const s = useStyles();
  const u = useUi();
  const ts = res.data?.tailscale;
  const peers = [...(ts?.peers ?? [])].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  const online = peers.filter((p) => p.online).length;
  return (
    <Card title="Tailscale" icon={<Globe20Color />} hue="cornflower" res={res as Res<unknown>} half testid="card-box-tailscale"
      count={ts ? `${online} of ${peers.length} online` : undefined}>
      {() => !ts || ts.available === false ? <NotAvailable text="Tailscale status is not readable right now." /> : (
        <>
          {ts.self && <Text>This box: <b>{ts.self.name}</b> <span className={s.mono} style={{ display: 'inline' }}>{ts.self.ip}</span></Text>}
          <div className={s.list}>
            {peers.length === 0 && <Text className={u.muted}>No peers.</Text>}
            {peers.map((p) => {
              const seen = parseWhen(p.lastSeen);
              return (
                <div key={`${p.name}${p.ip}`} className={s.line} style={{ gridTemplateColumns: 'minmax(0, 1fr) auto auto' }}>
                  <StatusDot dot={p.online ? 'ok' : 'off'} label={<Text weight={p.online ? 'semibold' : 'regular'}>{p.name}</Text>} />
                  <span className={s.mono}>{p.ip}</span>
                  <Text size={200} className={u.muted} style={{ whiteSpace: 'nowrap' }}>{p.os}{p.online ? ' · online' : seen ? ` · seen ${fmtAgo(seen)}` : ' · offline'}</Text>
                </div>
              );
            })}
          </div>
        </>
      )}
    </Card>
  );
}

function FirewallCard({ res }: { res: Res<BoxOverview> }) {
  const u = useUi();
  const fw = res.data?.firewall;
  return (
    <Card title="Firewall" icon={<ShieldCheckmark20Color />} hue="red" res={res as Res<unknown>} half testid="card-box-firewall"
      count={fw?.available ? (fw.active ? 'active' : 'INACTIVE') : undefined}>
      {() => !fw || !fw.available ? <NotAvailable text="The firewall status is not readable right now." /> : (
        <>
          <div>{fw.active ? <Badge appearance="filled" color="success">Active</Badge> : <Badge appearance="filled" color="danger">Inactive</Badge>}</div>
          {fw.summary ? <Code maxHeight={260}>{fw.summary}</Code> : <Text className={u.muted}>No rules reported.</Text>}
          <Text size={200} className={u.muted}>Read-only. {BOX_CAP} stays LAN-only; ports are never opened from here.</Text>
        </>
      )}
    </Card>
  );
}

function CertsCard({ res }: { res: Res<BoxOverview> }) {
  const s = useStyles();
  const u = useUi();
  const certs = [...(res.data?.certs ?? [])].sort((a, b) => a.daysLeft - b.daysLeft);
  const soon = certs.filter((c) => c.daysLeft < 14).length;
  return (
    <Card title="Certificates" icon={<Certificate20Color />} hue="marigold" res={res as Res<unknown>} half testid="card-box-certs"
      count={res.data ? (soon ? `${soon} expiring` : certs.length) : undefined}>
      {() => (
        <div className={s.list}>
          {certs.length === 0 && <Text className={u.muted}>No certificates found.</Text>}
          {certs.map((c) => {
            const t = certTone(c.daysLeft);
            return (
              <div key={`${c.file}${c.name}`} className={s.line} style={{ gridTemplateColumns: 'minmax(0, 1fr) auto' }}>
                <div style={{ minWidth: 0 }}>
                  <Text weight="semibold" className={u.trunc} style={{ display: 'block' }} title={c.name}>{c.name}</Text>
                  <Text size={200} className={u.muted} style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={c.file}>
                    until {fmtWhen(c.notAfter) || c.notAfter} · {c.file}
                  </Text>
                </div>
                <Badge appearance={t === 'success' ? 'tint' : 'filled'} color={t} data-testid="cert-days">
                  {c.daysLeft < 0 ? 'expired' : `${c.daysLeft} day${c.daysLeft === 1 ? '' : 's'} left`}
                </Badge>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

function CronCard({ res }: { res: Res<BoxOverview> }) {
  const s = useStyles();
  const u = useUi();
  const [q, setQ] = useState('');
  const all = res.data?.cron ?? [];
  const shown = all.filter((c) => matchText(q, c.source, c.schedule, c.command));
  return (
    <Card title="Scheduled jobs (cron)" icon={<CalendarClock20Color />} hue="seafoam" res={res as Res<unknown>} half testid="card-box-cron" count={res.data ? all.length : undefined}>
      {() => (
        <>
          {all.length > 8 && <Input size="small" contentBefore={<Search16Regular />} placeholder="Filter jobs" value={q} onChange={(_, d) => setQ(d.value)} aria-label="Filter cron jobs" />}
          {all.length === 0 && <Text className={u.muted}>No cron jobs found.</Text>}
          <div className={s.list}>
            {shown.map((c, i) => (
              <div key={`${c.source}${i}`} className={s.line} style={{ gridTemplateColumns: 'auto minmax(0, 1fr)' }}>
                <span className={s.mono} style={{ fontWeight: 600 }}>{c.schedule}</span>
                <div style={{ minWidth: 0 }}>
                  <div className={s.mono} title={c.command}>{c.command}</div>
                  <Text size={200} className={u.muted}>{c.source}</Text>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}

function Cards({ onChanged, refresh }: { onChanged: () => void; refresh: () => void }) {
  const res = useResource<BoxOverview>(`${API.box}/overview`, { every: 30_000 });
  const d = res.data;
  const snapWarn = d?.snapshots?.items?.some((x) => x.pct >= 70);
  const summary = !d ? (res.state === 'missing' ? 'Not available yet' : '')
    : [d.host, d.os, d.uptime !== undefined ? `up ${fmtUptime(d.uptime)}` : null, typeof d.load?.[0] === 'number' ? `load ${d.load[0].toFixed(2)}` : null,
      snapWarn ? 'snapshot filling up' : null].filter(Boolean).join(' · ');
  return (
    <Column title={BOX} icon={<Laptop24Color />} hue="navy" testid="col-box" summary={summary || 'This server: health, snapshots, services, network'}
      onRefresh={refresh} busy={res.busy}>
      <OverviewCard res={res} />
      <DisksCard res={res} />
      <SnapshotsCard res={res} onChanged={onChanged} />
      <ServicesCard res={res} onChanged={onChanged} />
      <TailscaleCard res={res} />
      <FirewallCard res={res} />
      <CertsCard res={res} />
      <CronCard res={res} />
    </Column>
  );
}

/** This server column: one overview request (every 30 s) feeds every card. */
export default function BoxColumn() {
  const outer = useContext(TickCtx);
  const [tick, setTick] = useState(0);
  const bump = () => setTick((t) => t + 1);
  return (
    <TickCtx.Provider value={outer * 1000 + tick}>
      <Cards onChanged={bump} refresh={bump} />
    </TickCtx.Provider>
  );
}
