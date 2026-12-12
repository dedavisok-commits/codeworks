import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button, Input, Dropdown, Option, Text, Badge, Spinner, makeStyles, tokens, Dialog, DialogSurface, DialogBody,
  DialogTitle, DialogContent, DialogActions, MessageBar, MessageBarBody,
} from '@fluentui/react-components';
import { Search20Regular, ArrowClockwise20Regular, Play20Filled, Open20Regular, Add20Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { STATUS } from '../theme';
import { ago, openOrContinue, type PastSession } from './actions';
import { BoxTag } from './BoxTag';
import { BOX_UNREACHABLE } from './boxes';

const useStyles = makeStyles({
  bar: { display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '12px' },
  table: { width: '100%', borderCollapse: 'separate', borderSpacing: '0', tableLayout: 'fixed' },
  th: { textAlign: 'left', fontWeight: tokens.fontWeightSemibold, color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, padding: '8px 12px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  tr: { ':hover': { backgroundColor: tokens.colorSubtleBackgroundHover } },
  td: { padding: '12px', borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, verticalAlign: 'middle' },
  title: { fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold, display: 'block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  snippet: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, display: 'block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  muted: { color: tokens.colorNeutralForeground3, whiteSpace: 'nowrap' },
  wide: { '@media (max-width: 900px)': { display: 'none' } },
});

/** Every Claude conversation on this machine, newest first, with Resume (or Open when it is already running here). */
export default function SessionList({ searchable = true, onNew }: { searchable?: boolean; onNew?: (project?: string) => void }) {
  const s = useStyles();
  const live = useApp((a) => a.sessions);
  const [rows, setRows] = useState<Array<PastSession & { snippet?: string }>>([]);
  const [projects, setProjects] = useState<string[]>([]);
  const [project, setProject] = useState('');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(100);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<{ resolve: (ok: boolean) => void } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const qs = new URLSearchParams({ limit: String(limit) });
    if (project) qs.set('project', project);
    if (q.trim()) qs.set('q', q.trim());
    const r = await api<{ sessions: Array<PastSession & { snippet?: string }>; projects: string[] }>(`/api/history?${qs}`).catch(() => null);
    if (r) { setRows(r.sessions); setProjects(r.projects ?? []); }
    setLoading(false);
  }, [project, q, limit]);

  useEffect(() => { const t = setTimeout(() => void load(), q ? 300 : 0); return () => clearTimeout(t); }, [load, q]);

  const liveById = useMemo(() => new Map(live.map((x) => [x.id, x])), [live]);

  const act = async (r: PastSession) => {
    setBusy(r.id); setError('');
    try {
      await openOrContinue(r, { confirmOutside: () => new Promise((resolve) => setConfirm({ resolve })) });
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };

  return (
    <div>
      {searchable && (
        <div className={s.bar}>
          <Input contentBefore={<Search20Regular />} placeholder="Search everything that was said…" value={q} onChange={(_, d) => setQ(d.value)} style={{ minWidth: 'min(420px, 100%)' }} />
          <Dropdown placeholder="All projects" value={project || 'All projects'} selectedOptions={[project]} onOptionSelect={(_, d) => setProject(d.optionValue ?? '')} style={{ minWidth: 220 }}>
            <Option value="">All projects</Option>
            {projects.map((p) => <Option key={p} value={p}>{p}</Option>)}
          </Dropdown>
          <Button icon={<ArrowClockwise20Regular />} appearance="subtle" onClick={() => void load()}>Refresh</Button>
          {onNew && <Button icon={<Add20Regular />} appearance="primary" onClick={() => onNew()}>New session</Button>}
        </div>
      )}
      {error && <MessageBar intent="error" style={{ marginBottom: 10 }}><MessageBarBody>{error}</MessageBarBody></MessageBar>}
      {loading && rows.length === 0 ? <Spinner label="Loading sessions…" /> : (
        <table className={s.table}>
          <thead>
            <tr><th className={s.th}>Conversation</th><th className={`${s.th} ${s.wide}`} style={{ width: 160 }}>Project</th><th className={s.th} style={{ width: 130 }}>Last activity</th><th className={`${s.th} ${s.wide}`} style={{ width: 100 }}>Messages</th><th className={s.th} style={{ width: 190 }}>Status</th><th className={s.th} style={{ width: 130 }} /></tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const lv = liveById.get(r.id);
              const running = lv && lv.status !== 'done';
              const hosted = running && !!lv?.tmux;
              return (
                <tr key={r.id} className={s.tr}>
                  <td className={s.td}>
                    <span className={s.title} title={r.title}>{r.title || '(untitled)'}</span>
                    {r.snippet && <span className={s.snippet}>{r.snippet}</span>}
                  </td>
                  <td className={`${s.td} ${s.wide}`}><Badge appearance="tint" color="brand">{r.project || '—'}</Badge><BoxTag host={lv?.host} /></td>
                  <td className={`${s.td} ${s.muted}`} title={new Date(r.lastActivity).toLocaleString()}>{ago(Math.max(r.lastActivity, lv?.lastEventAt ?? 0))}</td>
                  <td className={`${s.td} ${s.muted} ${s.wide}`}>{r.messageCount}</td>
                  <td className={s.td}>{running && lv!.host && lv!.hostDown ? <Badge appearance="tint" color="danger" data-testid="box-unreachable">{BOX_UNREACHABLE}</Badge> : running ? <Badge appearance="filled" color={STATUS[lv!.status].color}>{STATUS[lv!.status].label}{!hosted ? ' (elsewhere)' : ''}</Badge> : <Text className={s.muted}>Ended</Text>}</td>
                  <td className={s.td} style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <Button appearance={hosted ? 'secondary' : 'primary'} icon={hosted ? <Open20Regular /> : <Play20Filled />} disabled={busy === r.id} onClick={() => void act(r)}>
                      {busy === r.id ? 'Starting…' : hosted ? 'Open' : 'Resume'}
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {!loading && rows.length === 0 && <Text>No conversations found.</Text>}
      {rows.length >= limit && limit < 500 && <Button style={{ marginTop: 12 }} onClick={() => setLimit((l) => Math.min(500, l + 100))}>Show more</Button>}
      {confirm && (
        <Dialog open onOpenChange={() => { confirm.resolve(false); setConfirm(null); }}>
          <DialogSurface>
            <DialogBody>
              <DialogTitle>This conversation is open in another window</DialogTitle>
              <DialogContent>It is still running somewhere else (for example Windows Terminal). Resuming it here as well makes two copies that will drift apart. Close the other one first if you can.</DialogContent>
              <DialogActions>
                <Button onClick={() => { confirm.resolve(false); setConfirm(null); }}>Cancel</Button>
                <Button appearance="primary" onClick={() => { confirm.resolve(true); setConfirm(null); }}>Resume here anyway</Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </div>
  );
}
