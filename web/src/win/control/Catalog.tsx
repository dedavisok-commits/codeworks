import { useState, type ReactNode } from 'react';
import {
  Badge, Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Input, Text, makeStyles, tokens,
} from '@fluentui/react-components';
import { Bot20Color, ChevronDown16Regular, ChevronRight16Regular, Edit16Regular, Lightbulb20Color, Search16Regular } from '@fluentui/react-icons';
import FileEditor from './FileEditor';
import type { Agent, AgentsResp, Skill, SkillsResp } from './types';
import { groupBySource, matchText } from './lib';
import type { Hue } from './palette';
import { Card, Code, CopyButton, Field, useUi, type Res } from './ui';

const useStyles = makeStyles({
  group: { display: 'grid', gap: '6px' },
  groupHead: {
    background: 'none', border: 'none', margin: 0, fontFamily: 'inherit', textAlign: 'left', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px', padding: '3px 4px', borderRadius: '4px',
    color: tokens.colorNeutralForeground2, fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase300,
    ':hover': { background: tokens.colorSubtleBackgroundHover }, ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 230px), 1fr))', gap: '6px' },
  item: {
    margin: 0, fontFamily: 'inherit', fontSize: 'inherit', textAlign: 'left', boxSizing: 'border-box', cursor: 'pointer', display: 'grid', gap: '2px', padding: '6px 8px', borderRadius: '6px', minWidth: 0,
    background: tokens.colorNeutralBackground2, border: `1px solid ${tokens.colorNeutralStroke3}`, color: tokens.colorNeutralForeground1,
    ':hover': { background: tokens.colorNeutralBackground2Hover, border: `1px solid ${tokens.colorNeutralStroke1}` },
    ':focus-visible': { outline: `2px solid ${tokens.colorStrokeFocus2}` },
  },
  name: { display: 'flex', alignItems: 'center', gap: '4px', fontWeight: tokens.fontWeightSemibold, minWidth: 0 },
  desc: { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200 },
});

interface Item { name: string; source: string; origin?: string; description?: string; path?: string; editable: boolean }

export const SKILL_GROUPS: Record<string, string> = {
  user: 'Yours (~/.claude/skills)', project: 'In projects (.claude/skills)', plugin: 'From plugins', 'claude.ai': 'From claude.ai', bundled: 'Built into Claude Code',
};
export const AGENT_GROUPS: Record<string, string> = {
  user: 'Yours (~/.claude/agents)', project: 'In projects (.claude/agents)', plugin: 'From plugins', 'built-in': 'Built into Claude Code',
};

function Details({ item, group, onClose }: { item: Item; group: string; onClose: () => void }) {
  const u = useUi();
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface style={{ maxWidth: 'min(760px, calc(94vw / var(--cw-scale, 1)))' }} data-testid="catalog-details">
        <DialogBody>
          <DialogTitle>{item.name}</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 10 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}><Badge appearance="tint" color="brand">{group}</Badge>{!item.editable && <Badge appearance="outline" color="informative">read-only here</Badge>}</div>
            {item.description && <Text>{item.description}</Text>}
            {item.origin && <Field label="Comes from"><Text font="monospace" size={200}>{item.origin}</Text></Field>}
            {item.path && (
              <Field label="File">
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}><Code>{item.path}</Code><CopyButton text={item.path} /></div>
              </Field>
            )}
            {!item.editable && <Text size={200} className={u.muted}>Only your own and project skills and agents can be edited here; plugin, claude.ai and built-in ones are managed by their source.</Text>}
          </DialogContent>
          <DialogActions><Button onClick={onClose}>Close</Button></DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function CatalogCard({ title, icon, hue, kind, res, items, groups, startClosed, onChanged, half, testid }: {
  title: string; icon: ReactNode; hue: Hue; kind: 'skill' | 'agent'; res: Res<unknown>; items: Item[]; groups: Record<string, string>;
  startClosed: string[]; onChanged: () => void; half?: boolean; testid: string;
}) {
  const s = useStyles();
  const u = useUi();
  const [q, setQ] = useState('');
  const [closed, setClosed] = useState<Record<string, boolean>>(() => Object.fromEntries(startClosed.map((k) => [k, true])));
  const [edit, setEdit] = useState<Item | null>(null);
  const [view, setView] = useState<Item | null>(null);
  const shown = items.filter((i) => matchText(q, i.name, i.description, i.origin));
  const grouped = groupBySource(shown, Object.keys(groups));
  const editable = items.filter((i) => i.editable).length;
  return (
    <>
      <Card title={title} icon={icon} hue={hue} res={res} half={half} testid={testid} count={res.data ? items.length : undefined}>
        {() => (
          <>
            <Input size="small" contentBefore={<Search16Regular />} placeholder={`Filter ${title.toLowerCase()}`} value={q} onChange={(_, d) => setQ(d.value)} aria-label={`Filter ${title}`} />
            {items.length === 0 && <Text className={u.muted}>None found.</Text>}
            {items.length > 0 && shown.length === 0 && <Text className={u.muted}>Nothing matches "{q}".</Text>}
            {grouped.map((g) => {
              const open = !!q.trim() || !closed[g.source];
              return (
                <div key={g.source} className={s.group}>
                  <button className={s.groupHead} aria-expanded={open} onClick={() => setClosed((c) => ({ ...c, [g.source]: open }))}>
                    {open ? <ChevronDown16Regular /> : <ChevronRight16Regular />}{groups[g.source] ?? g.source}
                    <Badge appearance="tint" color="informative" size="small">{g.items.length}</Badge>
                  </button>
                  {open && (
                    <div className={s.grid}>
                      {g.items.map((i) => (
                        <button key={`${i.source}:${i.origin ?? ''}:${i.name}`} className={s.item} onClick={() => (i.editable && i.path ? setEdit(i) : setView(i))}
                          title={i.editable ? 'Open in the editor' : 'Details'} data-testid={`${kind}-${i.name}`}>
                          <span className={s.name}><span className={u.trunc}>{i.name}</span>{i.editable && <Edit16Regular style={{ flexShrink: 0, color: tokens.colorBrandForeground1 }} />}</span>
                          {i.description && <span className={s.desc}>{i.description}</span>}
                          {i.origin && i.source !== 'user' && <span className={`${u.small} ${u.trunc}`} title={i.origin}>{i.origin}</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            {editable > 0 && <Text size={200} className={u.muted}>Pencil = yours to edit (click to open). Others show their details.</Text>}
          </>
        )}
      </Card>
      {edit?.path && <FileEditor kind={kind} path={edit.path} name={edit.name} onClose={(saved) => { setEdit(null); if (saved) onChanged(); }} />}
      {view && <Details item={view} group={groups[view.source] ?? view.source} onClose={() => setView(null)} />}
    </>
  );
}

export function SkillsCard({ res, onChanged, half }: { res: Res<SkillsResp>; onChanged: () => void; half?: boolean }) {
  const items: Skill[] = res.data?.skills ?? [];
  return <CatalogCard title="Skills" icon={<Lightbulb20Color />} hue="marigold" kind="skill" res={res as Res<unknown>} items={items} groups={SKILL_GROUPS}
    startClosed={['bundled']} onChanged={onChanged} half={half} testid="card-skills" />;
}

export function AgentsCard({ res, onChanged, half }: { res: Res<AgentsResp>; onChanged: () => void; half?: boolean }) {
  const items: Agent[] = res.data?.agents ?? [];
  return <CatalogCard title="Agents" icon={<Bot20Color />} hue="teal" kind="agent" res={res as Res<unknown>} items={items} groups={AGENT_GROUPS}
    startClosed={['built-in']} onChanged={onChanged} half={half} testid="card-agents" />;
}
