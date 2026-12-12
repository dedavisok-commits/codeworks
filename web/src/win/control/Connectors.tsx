import { useEffect, useState, type ReactNode } from 'react';
import {
  Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Dropdown, Input, Link, MessageBar, MessageBarBody, Option,
  Radio, RadioGroup, Text, Tooltip, makeStyles, tokens,
} from '@fluentui/react-components';
import { AddCircle16Regular, Copy16Regular, Delete16Regular, Dismiss16Regular, LinkMultiple20Color, LockClosed12Regular, Open12Regular } from '@fluentui/react-icons';
import { useApp } from '../../store/app';
import { accountName, useAccounts } from '../parts/AccountTag';
import ApplyDialog from './ApplyDialog';
import { API, type McpPreviewBody, type McpResp, type McpScope, type McpServer, type McpType } from './types';
import { accountsLine, buildMcpAdd, mcpCopyBody, mcpRemoveBody, type KeyValueRow, type McpAccounts, type McpCopyBody, type McpForm } from './lib';
import { Field, MONO, useUi, Card, type Res } from './ui';
import { BOX } from '../../lib/box';
import { Slot } from '../../features/Slot';
import type { ConnectorFill } from '../../features/types';

const useStyles = makeStyles({
  row: {
    display: 'grid', gridTemplateColumns: 'minmax(90px, 0.6fr) auto minmax(0, 3fr) auto', alignItems: 'center', gap: '10px', padding: '6px 6px',
    borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, ':hover': { background: tokens.colorSubtleBackgroundHover },
  },
  mono: { fontFamily: MONO, fontSize: '12.5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
  kv: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.4fr) auto', gap: '6px', alignItems: 'center' },
});

export const SCOPE_TEXT: Record<McpScope, string> = {
  user: `user: every project on ${BOX}`,
  local: 'local: one project, only for you',
  project: 'project: one project, shared in its .mcp.json',
};
const TYPE_TEXT: Record<McpType, string> = {
  stdio: `stdio: runs a program on ${BOX}`,
  http: 'http: a remote server at a URL',
  sse: 'sse: a remote server (older streaming kind)',
};

/** Names of secrets only: a lock and the name, never a value. */
function SecretNames({ names, kind }: { names: string[]; kind: string }) {
  if (!names?.length) return null;
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4 }}>
      {names.map((n) => <Badge key={n} appearance="outline" color="informative" icon={<LockClosed12Regular />} title={`${kind} ${n} = ••••`}>{n}</Badge>)}
    </span>
  );
}

function Rows({ label, rows, setRows, namePlaceholder, add }: { label: string; rows: KeyValueRow[]; setRows: (r: KeyValueRow[]) => void; namePlaceholder: string; add: string }) {
  const s = useStyles();
  return (
    <Field label={label}>
      <div style={{ display: 'grid', gap: 6 }}>
        {rows.map((r, i) => (
          <div key={i} className={s.kv}>
            <Input size="small" placeholder={namePlaceholder} value={r.name} aria-label={`${label} name ${i + 1}`}
              onChange={(_, d) => setRows(rows.map((x, j) => (j === i ? { ...x, name: d.value } : x)))} input={{ style: { fontFamily: MONO } }} />
            <Input size="small" type="password" placeholder="value (kept secret)" value={r.value} autoComplete="off" aria-label={`${label} value ${i + 1}`}
              onChange={(_, d) => setRows(rows.map((x, j) => (j === i ? { ...x, value: d.value } : x)))} />
            <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} aria-label="Remove row" onClick={() => setRows(rows.filter((_, j) => j !== i))} />
          </div>
        ))}
        <div><Button size="small" icon={<AddCircle16Regular />} onClick={() => setRows([...rows, { name: '', value: '' }])}>{add}</Button></div>
      </div>
    </Field>
  );
}

/** `children`: the preview dialog, nested inside this one (a sibling modal would leave this one aria-hidden when it closes). */
function AddConnectorDialog({ onPreview, onClose, children }: { onPreview: (body: McpPreviewBody) => void; onClose: () => void; children?: ReactNode }) {
  const u = useUi();
  const projects = useApp((a) => a.projects);
  useEffect(() => { void useApp.getState().loadProjects(); }, []);
  const [f, setF] = useState<McpForm>({ name: '', scope: 'user', type: 'stdio', commandLine: '', url: '', env: [], headers: [], project: '' });
  const [err, setErr] = useState('');
  const set = (p: Partial<McpForm>) => { setF((x) => ({ ...x, ...p })); setErr(''); };
  // A feature's row at the top (connector recipes) puts first values into these boxes; they stay editable.
  // The scope and project already picked are kept (a recipe never resets them). A recipe with a key sets keyRecipe.
  const [keyRecipe, setKeyRecipe] = useState(false);
  const fill = (x: ConnectorFill) => {
    setKeyRecipe(x.fromKeyRecipe === true);
    setF((was) => ({
      ...was, name: x.name, type: x.type, commandLine: x.commandLine, url: x.url,
      env: x.secretRows.filter((r) => r.kind === 'env').map((r) => ({ name: r.name, value: '' })),
      headers: x.secretRows.filter((r) => r.kind === 'header').map((r) => ({ name: r.name, value: '' })),
    }));
    setErr('');
  };
  // A key is never written into a project's shared .mcp.json from a recipe.
  const keyInProject = keyRecipe && f.scope === 'project' && [...f.env, ...f.headers].some((r) => r.name.trim() !== '');
  const KEY_IN_PROJECT = "This recipe needs a key, and a key is never written into a project's shared file (.mcp.json). Pick \"all projects\" or \"one project, only for you\" above, or remove the key rows.";
  const preview = () => {
    if (keyInProject) { setErr(KEY_IN_PROJECT); return; }
    const r = buildMcpAdd(f);
    if (!r.ok) { setErr(r.error); return; }
    onPreview(r.body);
  };
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface style={{ maxWidth: 'min(860px, calc(94vw / var(--cw-scale, 1)))', width: 'min(860px, calc(94vw / var(--cw-scale, 1)))' }} data-testid="add-connector">
        <DialogBody>
          <DialogTitle>Add a connector (MCP server)</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 12 }}>
            <Slot name="connectors.start" props={{ fill }} />
            <Field label="Name">
              <Input value={f.name} onChange={(_, d) => set({ name: d.value })} placeholder="e.g. memory" input={{ style: { fontFamily: MONO } }} aria-label="Name" />
            </Field>
            <Field label="Where it applies">
              <RadioGroup value={f.scope} onChange={(_, d) => set({ scope: d.value as McpScope })} aria-label="Scope">
                {(Object.keys(SCOPE_TEXT) as McpScope[]).map((k) => <Radio key={k} value={k} label={SCOPE_TEXT[k]} />)}
              </RadioGroup>
            </Field>
            {f.scope !== 'user' && (
              <Field label="Project">
                <Dropdown placeholder="Pick the project" value={f.project ? f.project : ''} selectedOptions={f.project ? [f.project] : []}
                  onOptionSelect={(_, d) => set({ project: d.optionValue ?? '' })} aria-label="Project">
                  {projects.map((p) => <Option key={p.path} value={p.path} text={p.path}>{p.name} <span className={u.muted}>· {p.path}</span></Option>)}
                </Dropdown>
              </Field>
            )}
            <Field label="Kind">
              <RadioGroup value={f.type} onChange={(_, d) => set({ type: d.value as McpType })} aria-label="Type">
                {(Object.keys(TYPE_TEXT) as McpType[]).map((k) => <Radio key={k} value={k} label={TYPE_TEXT[k]} />)}
              </RadioGroup>
            </Field>
            {f.type === 'stdio' ? (
              <>
                <Field label="Command (as you would type it in a terminal)">
                  <Input value={f.commandLine} onChange={(_, d) => set({ commandLine: d.value })} placeholder="npx -y @modelcontextprotocol/server-memory"
                    input={{ style: { fontFamily: MONO } }} aria-label="Command" />
                </Field>
                <Rows label="Environment variables" rows={f.env} setRows={(env) => set({ env })} namePlaceholder="NAME" add="Add variable" />
              </>
            ) : (
              <>
                <Field label="URL">
                  <Input value={f.url} onChange={(_, d) => set({ url: d.value })} placeholder="https://example.com/mcp" input={{ style: { fontFamily: MONO } }} aria-label="URL" />
                </Field>
                <Rows label="Headers" rows={f.headers} setRows={(headers) => set({ headers })} namePlaceholder="Header-Name" add="Add header" />
              </>
            )}
            {keyInProject && <MessageBar intent="warning" layout="multiline" data-testid="key-in-project"><MessageBarBody>{KEY_IN_PROJECT}</MessageBarBody></MessageBar>}
            {err && !keyInProject && <MessageBar intent="error" layout="multiline"><MessageBarBody>{err}</MessageBarBody></MessageBar>}
            <Text size={200} className={u.muted}>Preview shows the exact command first, with secret values as ••••. Nothing is added until you press Apply.</Text>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Cancel</Button>
            <Button appearance="primary" onClick={preview} disabled={keyInProject} data-testid="connector-preview">Preview…</Button>
          </DialogActions>
        </DialogBody>
        {children}
      </DialogSurface>
    </Dialog>
  );
}

/** Local connectors (MCP servers Claude Code starts or calls), with add and remove through preview + confirm. */
export default function ConnectorsCard({ res, onChanged, half }: { res: Res<McpResp>; onChanged: () => void; half?: boolean }) {
  const s = useStyles();
  const u = useUi();
  const [adding, setAdding] = useState(false);
  const [pending, setPending] = useState<{ title: string; body: McpPreviewBody | McpCopyBody; danger?: boolean } | null>(null);
  const servers = res.data?.servers ?? [];
  // The accounts' names are the owner's own (Settings › Claude accounts), so the buttons say them.
  const accountList = useAccounts();
  const mainName = accountName('1', accountList);
  const secondName = accountName('2', accountList);
  // Present only while a second Claude account (claude2) exists (server: GET /mcp `accounts`).
  const accts = (res.data as (McpResp & { accounts?: McpAccounts }) | null | undefined)?.accounts;
  const remove = (x: McpServer) => setPending({ title: `Remove connector: ${x.name}`, body: mcpRemoveBody(x), danger: true });
  const copy = (name: string, to: '1' | '2') => setPending({ title: `Copy to ${accountName(to, accountList)}: ${name}`, body: mcpCopyBody(name, to) });
  const applyDialog = (p: { title: string; body: McpPreviewBody | McpCopyBody; danger?: boolean }) => (
    <ApplyDialog title={p.title} danger={p.danger} applyLabel={p.body.op === 'remove' ? 'Remove' : p.body.op === 'copy' ? 'Copy' : 'Add'}
      preview={{ url: `${API.claude}/mcp/preview`, body: p.body }} applyUrl={`${API.claude}/mcp/apply`}
      onClose={(applied) => { setPending(null); if (applied) { setAdding(false); onChanged(); } }} />
  );
  return (
    <>
      <Card title="Connectors" icon={<LinkMultiple20Color />} hue="blue" res={res as Res<unknown>} half={half} testid="card-connectors"
        count={res.data ? servers.length : undefined}
        actions={<Button size="small" icon={<AddCircle16Regular />} onClick={() => setAdding(true)} disabled={res.state === 'missing'}>Add connector</Button>}>
        {() => (
          <>
            {accts && (
              <div data-testid="mcp-accounts" style={{ display: 'grid', gap: 4, padding: '4px 6px 8px' }}>
                <Text size={200} weight="semibold">{accountsLine(accts, { main: mainName, second: secondName })}</Text>
                {(accts.onlyMain.length > 0 || accts.onlyClaude2.length > 0) && (
                  <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {accts.onlyMain.map((n) => (
                      <Tooltip key={`m:${n}`} content={`Add this tool server to ${secondName} as well (you see the command and confirm first)`} relationship="description">
                        <Button size="small" icon={<Copy16Regular />} data-testid={`copy-to-claude2-${n}`} onClick={() => copy(n, '2')}>Copy {n} to {secondName}</Button>
                      </Tooltip>
                    ))}
                    {accts.onlyClaude2.map((n) => (
                      <Tooltip key={`c:${n}`} content={`Add this tool server to ${mainName} as well (you see the command and confirm first)`} relationship="description">
                        <Button size="small" icon={<Copy16Regular />} data-testid={`copy-to-main-${n}`} onClick={() => copy(n, '1')}>Copy {n} to {mainName}</Button>
                      </Tooltip>
                    ))}
                  </span>
                )}
                <Text size={200} className={u.muted}>Adding or removing a tool server for all projects (or one project, just for you) now changes both accounts.</Text>
              </div>
            )}
            {servers.length === 0 && <Text className={u.muted}>No local MCP servers configured.</Text>}
            <div role="list">
              {servers.map((x) => (
                <div key={`${x.scope}:${x.name}:${x.project ?? ''}`} className={s.row} role="listitem" data-testid={`mcp-${x.name}`}>
                  <div style={{ minWidth: 0 }}>
                    <Text weight="semibold" className={u.trunc} style={{ display: 'block' }}>{x.name}</Text>
                    {x.project && <Text size={200} className={u.muted} title={x.project} style={{ display: 'block' }}>{x.project.split('/').filter(Boolean).pop()}</Text>}
                  </div>
                  <span style={{ display: 'inline-flex', gap: 4 }}>
                    <Tooltip content={SCOPE_TEXT[x.scope] ?? x.scope} relationship="description"><Badge appearance="tint" color={x.scope === 'user' ? 'brand' : x.scope === 'project' ? 'success' : 'important'}>{x.scope}</Badge></Tooltip>
                    <Tooltip content={TYPE_TEXT[x.type] ?? x.type} relationship="description"><Badge appearance="outline" color="informative">{x.type}</Badge></Tooltip>
                  </span>
                  <div style={{ display: 'grid', gap: 3, minWidth: 0 }}>
                    <span className={s.mono} title={x.url ?? [x.command, ...(x.args ?? [])].filter(Boolean).join(' ')}>
                      {x.url ?? [x.command, ...(x.args ?? [])].filter(Boolean).join(' ')}
                    </span>
                    {(x.envNames?.length || x.headerNames?.length) ? (
                      <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                        <SecretNames names={x.envNames ?? []} kind="env" /><SecretNames names={x.headerNames ?? []} kind="header" />
                      </span>
                    ) : null}
                  </div>
                  <Tooltip content="Remove (you see the exact command and confirm first)" relationship="description">
                    <Button size="small" appearance="subtle" icon={<Delete16Regular />} aria-label={`Remove ${x.name}`} onClick={() => remove(x)} />
                  </Tooltip>
                </div>
              ))}
            </div>
            <Text size={200} className={u.muted}>
              claude.ai connectors (Gmail, Calendar, Drive…) are managed on claude.ai, not here.{' '}
              <Link href="https://claude.ai/settings/connectors" target="_blank" rel="noreferrer">Open claude.ai connectors <Open12Regular /></Link>
            </Text>
          </>
        )}
      </Card>
      {adding && (
        <AddConnectorDialog onClose={() => setAdding(false)} onPreview={(body) => setPending({ title: `Add connector: ${body.name}`, body })}>
          {pending && pending.body.op === 'add' && applyDialog(pending)}
        </AddConnectorDialog>
      )}
      {pending && !(adding && pending.body.op === 'add') && applyDialog(pending)}
    </>
  );
}
