import { useEffect, useState, type ReactNode } from 'react';
import {
  Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Input, Menu, MenuItem, MenuList, MenuPopover, MenuTrigger,
  Link, Spinner, Switch, Text, Tooltip, makeStyles, tokens,
} from '@fluentui/react-components';
import {
  AddCircle16Regular, ArrowDownload16Regular, ArrowSync16Regular, Delete16Regular, MoreHorizontal16Regular, PuzzlePiece20Color, Search16Regular, Copy16Regular,
} from '@fluentui/react-icons';
import { openHelp } from '../../help/open';
import ApplyDialog from './ApplyDialog';
import { API, type MarketItem, type MarketResp, type Plugin, type PluginAction, type PluginsResp } from './types';
import { matchText } from './lib';
import { Card, NotAvailable, copyText, useResource, useUi, type Res } from './ui';

const useStyles = makeStyles({
  row: {
    display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr) auto auto', alignItems: 'center', gap: '10px', padding: '6px 6px', borderRadius: '6px',
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, ':hover': { background: tokens.colorSubtleBackgroundHover },
  },
  name: { display: 'flex', alignItems: 'baseline', gap: '6px', minWidth: 0, flexWrap: 'wrap' },
  provides: { display: 'flex', flexWrap: 'wrap', gap: '4px', justifyContent: 'flex-end', maxWidth: '420px' },
  market: {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '10px', alignItems: 'center', padding: '8px 6px',
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`,
  },
  clamp: { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
});

const ACTION_TEXT: Record<PluginAction, string> = { enable: 'Turn on', disable: 'Turn off', install: 'Install', uninstall: 'Uninstall', update: 'Update' };

/** What a plugin brings, as small colored chips. */
function Provides({ p }: { p: Plugin }) {
  const s = useStyles();
  const v = p.provides ?? { skills: 0, commands: 0, agents: 0, hooks: false, mcpServers: [], lspServers: [] };
  const n = (x: number, one: string, many: string) => `${x} ${x === 1 ? one : many}`;
  return (
    <div className={s.provides}>
      {v.skills > 0 && <Badge appearance="tint" color="success">{n(v.skills, 'skill', 'skills')}</Badge>}
      {v.commands > 0 && <Badge appearance="tint" color="brand">{n(v.commands, 'command', 'commands')}</Badge>}
      {v.agents > 0 && <Badge appearance="tint" color="important">{n(v.agents, 'agent', 'agents')}</Badge>}
      {v.hooks && <Badge appearance="tint" color="warning">hooks</Badge>}
      {(v.mcpServers ?? []).map((m) => <Badge key={`m${m}`} appearance="tint" color="informative" title="MCP server (connector)">MCP: {m}</Badge>)}
      {(v.lspServers ?? []).map((m) => <Badge key={`l${m}`} appearance="tint" color="subtle" title="Language server">LSP: {m}</Badge>)}
    </div>
  );
}

/** `children`: the install preview, nested inside this dialog (a sibling modal would leave this one aria-hidden when it closes). */
function MarketplaceDialog({ onPick, onClose, children }: { onPick: (m: MarketItem) => void; onClose: () => void; children?: ReactNode }) {
  const s = useStyles();
  const u = useUi();
  const [q, setQ] = useState('');
  const [deb, setDeb] = useState('');
  useEffect(() => { const h = setTimeout(() => setDeb(q.trim()), 300); return () => clearTimeout(h); }, [q]);
  const res = useResource<MarketResp>(`${API.claude}/marketplace?q=${encodeURIComponent(deb)}`);
  const list = res.data?.available ?? [];
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface style={{ maxWidth: 'min(980px, calc(94vw / var(--cw-scale, 1)))', width: 'min(980px, calc(94vw / var(--cw-scale, 1)))' }} data-testid="marketplace-dialog">
        <DialogBody>
          <DialogTitle>Add a plugin</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 10 }}>
            <Input autoFocus contentBefore={<Search16Regular />} placeholder="Search the marketplaces you have added…" value={q} onChange={(_, d) => setQ(d.value)} />
            <div style={{ maxHeight: 'calc(58dvh / var(--cw-scale, 1))', overflowY: 'auto', minHeight: 120 }}>
              {res.state === 'missing' ? <NotAvailable /> : res.state === 'error' && !res.data ? <Text style={{ color: tokens.colorPaletteRedForeground1 }}>{res.error}</Text>
                : !res.data ? <Spinner size="tiny" label="Searching…" labelPosition="after" style={{ justifyContent: 'flex-start' }} />
                : list.length === 0 ? <Text className={u.muted}>{deb ? `Nothing matches "${deb}".` : 'No plugins available.'}</Text>
                : list.map((m) => (
                  <div key={m.id} className={s.market}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'baseline', flexWrap: 'wrap' }}>
                        <Text weight="semibold">{m.name}</Text><Text size={200} className={u.muted}>{m.marketplace}</Text>
                      </div>
                      {m.description && <div className={s.clamp} title={m.description}>{m.description}</div>}
                    </div>
                    {m.installed
                      ? <Badge appearance="tint" color="success">Installed</Badge>
                      : <Button size="small" icon={<ArrowDownload16Regular />} onClick={() => onPick(m)}>Install…</Button>}
                  </div>
                ))}
            </div>
            <Text size={200} className={u.muted}>Install shows exactly what would run first. Nothing is installed until you press Apply.</Text>
          </DialogContent>
          <DialogActions><Button onClick={onClose}>Close</Button></DialogActions>
        </DialogBody>
        {children}
      </DialogSurface>
    </Dialog>
  );
}

/** Installed Claude Code plugins: on/off, version, what each provides; install, update and uninstall through preview + confirm. */
export default function PluginsCard({ res, onChanged, half }: { res: Res<PluginsResp>; onChanged: () => void; half?: boolean }) {
  const s = useStyles();
  const u = useUi();
  const [act, setAct] = useState<{ action: PluginAction; id: string; name: string } | null>(null);
  const [market, setMarket] = useState(false);
  const [q, setQ] = useState('');
  const plugins = res.data?.plugins ?? [];
  const on = plugins.filter((p) => p.enabled).length;
  const shown = plugins.filter((p) => matchText(q, p.name, p.id, p.description, p.marketplace));
  const applyDialog = act && (
    <ApplyDialog title={`${ACTION_TEXT[act.action]} plugin: ${act.name}`} applyLabel={ACTION_TEXT[act.action]}
      danger={act.action === 'uninstall'}
      option={act.action === 'uninstall' ? { key: 'deleteData', label: 'Also delete its saved data (otherwise reinstalling restores it)' } : undefined}
      preview={{ url: `${API.claude}/plugins/preview`, body: { action: act.action, id: act.id } }}
      applyUrl={`${API.claude}/plugins/apply`}
      onClose={(applied) => { setAct(null); if (applied) onChanged(); }} />
  );
  return (
    <>
      <Card title="Plugins" icon={<PuzzlePiece20Color />} hue="grape" res={res as Res<unknown>} half={half} testid="card-plugins"
        count={res.data ? `${on} of ${plugins.length} on` : undefined}
        actions={<Button size="small" icon={<AddCircle16Regular />} onClick={() => setMarket(true)} disabled={res.state === 'missing'}>Add plugin</Button>}>
        {() => (
          <>
            {plugins.length > 8 && <Input size="small" contentBefore={<Search16Regular />} placeholder="Filter plugins" value={q} onChange={(_, d) => setQ(d.value)} />}
            {plugins.length === 0 && <Text className={u.muted}>No plugins installed. Add one from a marketplace.</Text>}
            <div role="list">
              {shown.map((p) => (
                <div key={p.id} className={s.row} role="listitem" data-testid={`plugin-${p.id}`}>
                  <Tooltip content={p.enabled ? 'On: click to turn it off (you confirm first)' : 'Off: click to turn it on (you confirm first)'} relationship="description">
                    <Switch checked={!!p.enabled} aria-label={`${p.enabled ? 'Turn off' : 'Turn on'} ${p.name}`}
                      onChange={() => setAct({ action: p.enabled ? 'disable' : 'enable', id: p.id, name: p.name })} />
                  </Tooltip>
                  <div style={{ minWidth: 0 }}>
                    <div className={s.name}>
                      <Text weight="semibold">{p.name}</Text>
                      {p.version && <Text size={200} className={u.muted}>v{p.version}</Text>}
                      {p.marketplace && <Text size={200} className={u.muted}>· {p.marketplace}</Text>}
                    </div>
                    {p.description && <div className={u.trunc} title={p.description}><Text size={200} className={u.muted}>{p.description}</Text></div>}
                  </div>
                  <Provides p={p} />
                  <Menu>
                    <MenuTrigger disableButtonEnhancement>
                      <Button size="small" appearance="subtle" icon={<MoreHorizontal16Regular />} aria-label={`More for ${p.name}`} />
                    </MenuTrigger>
                    <MenuPopover><MenuList>
                      <MenuItem icon={<ArrowSync16Regular />} onClick={() => setAct({ action: 'update', id: p.id, name: p.name })}>Update…</MenuItem>
                      <MenuItem icon={<Delete16Regular />} onClick={() => setAct({ action: 'uninstall', id: p.id, name: p.name })}>Uninstall…</MenuItem>
                      {p.path && <MenuItem icon={<Copy16Regular />} onClick={() => void copyText(p.path)}>Copy folder path</MenuItem>}
                    </MenuList></MenuPopover>
                  </Menu>
                </div>
              ))}
            </div>
            <Text size={200} className={u.muted} data-testid="plugins-mods-note">
              Plugins installed here are for every session. Mods for one project, checked first, are in a session's worksheet › Add window › Mods.{' '}
              <Link as="button" onClick={() => openHelp('mods')}>About mods</Link>
            </Text>
            {(res.data?.marketplaces ?? []).length > 0 && (
              <Text size={200} className={u.muted}>
                Marketplaces: {(res.data?.marketplaces ?? []).map((m, i) => <span key={m.name} title={m.source}>{i ? ', ' : ''}<b>{m.name}</b></span>)}
              </Text>
            )}
          </>
        )}
      </Card>
      {market && (
        <MarketplaceDialog onClose={() => setMarket(false)} onPick={(m) => setAct({ action: 'install', id: m.id, name: m.name })}>
          {act && applyDialog}
        </MarketplaceDialog>
      )}
      {act && !market && applyDialog}
    </>
  );
}
