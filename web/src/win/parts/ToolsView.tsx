import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Input, Spinner, Text, Tooltip, makeStyles, tokens } from '@fluentui/react-components';
import { ChevronDown12Regular, ChevronRight12Regular, Search16Regular, Open16Regular, ArrowClockwise16Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import type { SessionView } from '../../lib/types';
import { IS_CLEAN, PROFILE } from '../../profile';
import { useFeatureOn } from '../../features/state';
import { BOX } from '../../lib/box';
import { Slot } from '../../features/Slot';

interface ServerInfo {
  name: string; label: string; kind: 'claude.ai' | 'local' | 'plugin'; status: 'connected' | 'connecting' | 'failed' | 'configured';
  tools: string[]; calls: number; lastAt: number; toolCalls: Record<string, number>;
  settings?: { scope: string; type: string; command?: string; url?: string; envNames?: string[] }; manage?: string;
}
interface UseCount { name: string; calls: number; lastAt: number }
interface ToolsResp {
  servers: ServerInfo[]; skillsUsed: UseCount[]; agentsUsed: UseCount[]; workflows: number; builtinUsed: UseCount[]; transcriptFound: boolean;
  inventory: { skills: string[]; agents: string[]; plugins: Array<{ name: string; path: string; version?: string; source?: string }> } | null;
}
interface BoxResp {
  openclaw: { live: boolean; status: string; fingerprint?: string; pinMatches?: boolean | null; uptime?: string; controlUi: string; dashboards: Array<{ name: string; url: string }> } | null;
  services: Array<{ unit: string; active: string }>;
}

const useStyles = makeStyles({
  root: { padding: '8px 12px', display: 'grid', gap: '10px', alignContent: 'start', height: '100%', overflow: 'auto', boxSizing: 'border-box' },
  section: { display: 'grid', gap: '4px' },
  head: { display: 'flex', alignItems: 'center', gap: '8px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, paddingBottom: '3px' },
  row: { display: 'grid', gridTemplateColumns: '14px 1fr auto auto', gap: '8px', alignItems: 'center', padding: '3px 4px', borderRadius: '4px', cursor: 'pointer', ':hover': { background: tokens.colorSubtleBackgroundHover } },
  dot: { width: '9px', height: '9px', borderRadius: '50%' },
  muted: { color: tokens.colorNeutralForeground3 },
  sub: { paddingLeft: '22px', display: 'grid', gap: '2px' },
  chips: { display: 'flex', flexWrap: 'wrap', gap: '4px' },
});

const STATUS_COLOR: Record<ServerInfo['status'], string> = { connected: '#16a34a', connecting: '#f59e0b', failed: '#dc2626', configured: '#64748b' };
const STATUS_TEXT: Record<ServerInfo['status'], string> = { connected: 'connected', connecting: 'connecting…', failed: 'failed to connect', configured: 'configured, not loaded in this session' };
const KIND_TEXT: Record<ServerInfo['kind'], string> = { 'claude.ai': 'claude.ai connectors', local: 'Local connectors (MCP servers on this box)', plugin: 'From plugins' };

function ago(ts: number): string {
  if (!ts) return '';
  const m = Math.round((Date.now() - ts) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  if (m < 24 * 60) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
}
const skillSource = (n: string) => (n.startsWith('anthropic-skills:') ? 'claude.ai' : n.includes(':') ? `plugin ${n.split(':')[0]}` : 'built-in / yours');

/** Tools & connectors: what this session can use, what it has used, and what runs on the home box. Read-only. */
export default function ToolsView({ session }: { session: SessionView }) {
  const s = useStyles();
  const [data, setData] = useState<ToolsResp | null>(null);
  const [box, setBox] = useState<BoxResp | null>(null);
  const openclawOn = useFeatureOn('openclaw'); // Settings › Features › OpenClaw
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () => {
      api<ToolsResp>(`/api/sessions/${encodeURIComponent(session.id)}/tools`).then((r) => { if (live) { setData(r); setErr(''); } }).catch((e) => live && setErr((e as Error).message));
      // What runs on this server: the OpenClaw gateway (while OpenClaw is switched on) and the home edition's own services.
      if (!IS_CLEAN || openclawOn) api<BoxResp>('/api/box/status').then((r) => live && setBox(r)).catch(() => undefined);
      else setBox(null);
    };
    load();
    const h = setInterval(load, 30_000);
    return () => { live = false; clearInterval(h); };
  }, [session.id, n, openclawOn]);

  const f = q.trim().toLowerCase();
  const match = (...xs: Array<string | undefined>) => !f || xs.some((x) => x?.toLowerCase().includes(f));
  const used = useMemo(() => new Map((data?.skillsUsed ?? []).map((u) => [u.name, u])), [data]);
  const agentUse = useMemo(() => new Map((data?.agentsUsed ?? []).map((u) => [u.name, u])), [data]);
  if (err && !data) return <div className={s.root}><Text style={{ color: tokens.colorPaletteRedForeground1 }}>{err}</Text></div>;
  if (!data) return <div className={s.root}><Spinner size="tiny" label="Reading this session's tools…" /></div>;

  const toggle = (k: string) => setOpen((o) => ({ ...o, [k]: !o[k] }));
  const kinds: ServerInfo['kind'][] = ['claude.ai', 'local', 'plugin'];
  const skills = [...new Set([...(data.inventory?.skills ?? []), ...data.skillsUsed.map((x) => x.name)])]
    .sort((a, b) => (used.get(b)?.calls ?? 0) - (used.get(a)?.calls ?? 0) || a.localeCompare(b));
  const agents = [...new Set([...(data.inventory?.agents ?? []), ...data.agentsUsed.map((x) => x.name)])]
    .sort((a, b) => (agentUse.get(b)?.calls ?? 0) - (agentUse.get(a)?.calls ?? 0) || a.localeCompare(b));
  const oc = box?.openclaw;
  // Only the server's verdict (null when no pin is set up, which is always the case in the clean edition).
  const pinOk = oc?.pinMatches ?? null;

  return (
    <div className={s.root} data-testid="tools-view">
      <div style={{ display: 'flex', gap: 6 }}>
        <Input size="small" style={{ flex: 1 }} contentBefore={<Search16Regular />} placeholder="Filter connectors, tools, skills, plugins…" value={q} onChange={(_, d) => setQ(d.value)} />
        <Tooltip content="Refresh now" relationship="label"><Button size="small" appearance="subtle" icon={<ArrowClockwise16Regular />} onClick={() => setN((x) => x + 1)} /></Tooltip>
      </div>
      {!data.transcriptFound && <Text size={200} className={s.muted}>This session has no transcript yet; what it has loaded shows up after its first reply.</Text>}

      {kinds.map((k) => {
        const list = data.servers.filter((x) => x.kind === k && match(x.label, x.name, ...x.tools));
        if (!list.length) return null;
        return (
          <div key={k} className={s.section}>
            <div className={s.head}><Text weight="semibold">{KIND_TEXT[k]}</Text><Badge appearance="tint" size="small">{list.length}</Badge>
              {k === 'claude.ai' && <a href="https://claude.ai/settings/connectors" target="_blank" rel="noreferrer" style={{ marginLeft: 'auto', fontSize: 12 }}>Manage at claude.ai <Open16Regular style={{ verticalAlign: 'middle' }} /></a>}
            </div>
            {list.map((x) => (
              <div key={x.name}>
                <div className={s.row} onClick={() => toggle(x.name)} role="button" aria-expanded={!!open[x.name]} data-testid={`server-${x.name}`}>
                  {open[x.name] ? <ChevronDown12Regular /> : <ChevronRight12Regular />}
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <span className={s.dot} style={{ background: STATUS_COLOR[x.status] }} title={STATUS_TEXT[x.status]} />
                    <Text weight={x.calls ? 'semibold' : 'regular'} truncate wrap={false}>{x.label}</Text>
                    {x.status !== 'connected' && <Text size={200} style={{ color: STATUS_COLOR[x.status] }}>{STATUS_TEXT[x.status]}</Text>}
                  </span>
                  <Text size={200} className={s.muted}>{x.tools.length} tools</Text>
                  <Text size={200} weight={x.calls ? 'semibold' : 'regular'} className={x.calls ? undefined : s.muted}>{x.calls ? `used ${x.calls}× · ${ago(x.lastAt)}` : 'not used'}</Text>
                </div>
                {open[x.name] && (
                  <div className={s.sub}>
                    {x.settings && <Text size={200} className={s.muted}>{x.settings.scope} · {x.settings.type}{x.settings.command ? ` · ${x.settings.command}` : ''}{x.settings.url ? ` · ${x.settings.url}` : ''}{x.settings.envNames?.length ? ` · env: ${x.settings.envNames.join(', ')}` : ''}</Text>}
                    <div className={s.chips}>
                      {x.tools.filter((t) => match(t, x.label)).map((t) => <Badge key={t} appearance={x.toolCalls[t] ? 'filled' : 'outline'} color={x.toolCalls[t] ? 'brand' : 'informative'} size="small">{t}{x.toolCalls[t] ? ` ×${x.toolCalls[t]}` : ''}</Badge>)}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        );
      })}

      <div className={s.section}>
        <div className={s.head}><Text weight="semibold">Skills</Text><Badge appearance="tint" size="small">{skills.length}</Badge><Text size={200} className={s.muted} style={{ marginLeft: 'auto' }}>{data.skillsUsed.length} used in this session</Text></div>
        <div className={s.chips}>
          {skills.filter((n) => match(n)).map((n) => { const u = used.get(n); return <Tooltip key={n} content={`${skillSource(n)}${u ? ` · used ${u.calls}×, ${ago(u.lastAt)}` : ' · not used in this session'}`} relationship="description"><Badge appearance={u ? 'filled' : 'outline'} color={u ? 'success' : 'informative'}>{n}{u ? ` ×${u.calls}` : ''}</Badge></Tooltip>; })}
        </div>
      </div>

      <div className={s.section}>
        <div className={s.head}><Text weight="semibold">Agents</Text><Badge appearance="tint" size="small">{agents.length}</Badge><Text size={200} className={s.muted} style={{ marginLeft: 'auto' }}>{data.workflows ? `${data.workflows} workflows run · ` : ''}{data.agentsUsed.reduce((a, x) => a + x.calls, 0)} agent runs</Text></div>
        <div className={s.chips}>
          {agents.filter((n) => match(n)).map((n) => { const u = agentUse.get(n); return <Badge key={n} appearance={u ? 'filled' : 'outline'} color={u ? 'important' : 'informative'}>{n}{u ? ` ×${u.calls}` : ''}</Badge>; })}
        </div>
      </div>

      {data.inventory?.plugins?.length ? (
        <div className={s.section}>
          <div className={s.head}><Text weight="semibold">Plugins</Text><Badge appearance="tint" size="small">{data.inventory.plugins.length}</Badge></div>
          {data.inventory.plugins.filter((p) => match(p.name, p.source)).map((p) => <Text key={p.name} size={200}><b>{p.name}</b>{p.version ? ` ${p.version}` : ''}<span className={s.muted}>{p.source ? ` · ${p.source}` : ''}</span></Text>)}
        </div>
      ) : null}

      <div className={s.section}>
        <div className={s.head}><Text weight="semibold">Built-in tools used</Text></div>
        <div className={s.chips}>{data.builtinUsed.filter((u) => match(u.name)).slice(0, 30).map((u) => <Badge key={u.name} appearance="tint" color="subtle">{u.name} ×{u.calls}</Badge>)}</div>
      </div>

      {box && (box.openclaw || box.services.length > 0) && (
        <div className={s.section} data-testid="box-status">
          <div className={s.head}><Text weight="semibold">On {BOX}</Text><Text size={200} className={s.muted} style={{ marginLeft: 'auto' }}>read-only</Text></div>
          {oc && (
            <div style={{ display: 'grid', gap: 3 }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className={s.dot} style={{ background: oc.live ? '#16a34a' : '#dc2626' }} />
                <Text weight="semibold">{PROFILE.gatewayLabel}</Text>
                <Text size={200} className={s.muted}>{oc.live ? `live${oc.uptime ? ` · up ${oc.uptime.replace(/^(\d+)-/, '$1d ')}` : ''}` : oc.status}</Text>
              </span>
              {oc.fingerprint && <Text size={200} className={s.muted} font="monospace" title={oc.fingerprint}>TLS {oc.fingerprint.slice(0, 8)}…{oc.fingerprint.slice(-8)} {pinOk === true ? '✓ matches the phone’s pin' : pinOk === false ? '⚠ does NOT match the phone’s pin' : ''}</Text>}
              <span style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                {oc.controlUi && <a href={oc.controlUi} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>OpenClaw Control <Open16Regular style={{ verticalAlign: 'middle' }} /></a>}
                {oc.dashboards.map((d) => <a key={d.url} href={d.url} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>{d.name} <Open16Regular style={{ verticalAlign: 'middle' }} /></a>)}
              </span>
            </div>
          )}
          {box.services.map((x) => (
            <span key={x.unit} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className={s.dot} style={{ background: x.active.startsWith('active') ? '#16a34a' : x.active.startsWith('failed') ? '#dc2626' : '#64748b' }} />
              <Text size={200}>{x.unit.replace(/\.service$/, '')}</Text><Text size={200} className={s.muted}>{x.active}</Text>
            </span>
          ))}
        </div>
      )}
      <Slot name="tools.section" props={{ session }} />
    </div>
  );
}
