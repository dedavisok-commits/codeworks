import { useEffect, useState } from 'react';
import { Badge, Button, Combobox, Dropdown, Option, Text, Tooltip, makeStyles } from '@fluentui/react-components';
import { LockClosed12Regular, Settings20Color } from '@fluentui/react-icons';
import ApplyDialog from './ApplyDialog';
import { API, type ClaudeSettings } from './types';
import { modeLabel } from './lib';
import { TEXT } from './palette';
import { Card, Code, Field, MONO, useUi, type Res } from './ui';

const useStyles = makeStyles({
  pick: { display: 'flex', alignItems: 'flex-end', gap: '10px', flexWrap: 'wrap' },
  two: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: '10px 16px', alignItems: 'start' },
});

/** Model names Claude Code accepts as aliases; any full model id can be typed too. */
const MODELS = ['opus', 'sonnet', 'haiku', 'opusplan', 'default'];
/** `claude --help` lists these effort levels. */
const EFFORTS = [
  { id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }, { id: 'xhigh', label: 'Extra high' }, { id: 'max', label: 'Max' },
];

function Chips({ items, color, limit = 14, mono }: { items: string[]; color: 'success' | 'danger' | 'informative' | 'brand'; limit?: number; mono?: boolean }) {
  const u = useUi();
  const [all, setAll] = useState(false);
  if (!items.length) return <Text size={200} className={u.muted}>None</Text>;
  const shown = all ? items : items.slice(0, limit);
  return (
    <div className={u.chips}>
      {shown.map((x, i) => <Badge key={`${x}${i}`} appearance="tint" color={color} style={mono ? { fontFamily: MONO } : undefined} title={x}>{x}</Badge>)}
      {items.length > limit && <Button size="small" appearance="transparent" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${items.length}`}</Button>}
    </div>
  );
}

/** Claude Code's user settings: model and effort can be changed (preview + confirm); permissions, hooks and env are shown. */
export default function SettingsCard({ res, onChanged, half }: { res: Res<ClaudeSettings>; onChanged: () => void; half?: boolean }) {
  const s = useStyles();
  const u = useUi();
  const cur = res.data;
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [pending, setPending] = useState<{ model?: string; effortLevel?: string } | null>(null);
  // Start from what is set now, and follow it when it changes (after an apply or a refresh).
  useEffect(() => { setModel(cur?.model ?? ''); setEffort(cur?.effortLevel ?? ''); }, [cur?.model, cur?.effortLevel]);
  const change: { model?: string; effortLevel?: string } = {};
  if (model.trim() && model.trim() !== (cur?.model ?? '')) change.model = model.trim();
  if (effort && effort !== (cur?.effortLevel ?? '')) change.effortLevel = effort;
  const modelOk = !model.trim() || /^[A-Za-z0-9._:-]+(\[[A-Za-z0-9]+\])?$/.test(model.trim());
  const changed = Object.keys(change).length > 0 && modelOk;
  const models = [...new Set([...(cur?.model ? [cur.model] : []), ...MODELS])];
  const perms = cur?.permissions ?? { allow: [], deny: [] };
  const hooks = cur?.hooks ?? [];
  return (
    <>
      <Card title="Settings & hooks" icon={<Settings20Color />} hue="cornflower" res={res as Res<unknown>} half={half} testid="card-settings">
        {() => (
          <>
            <div className={s.pick}>
              <Field label="Model">
                {/* Typing a name that isn't in the list makes Fluent clear the selection (an option select with no value):
                    that must not wipe what was typed. */}
                <Combobox freeform value={model} selectedOptions={models.includes(model) ? [model] : []} placeholder="Not set" aria-label="Model" style={{ minWidth: 220 }}
                  onChange={(e) => setModel((e.target as HTMLInputElement).value)} onOptionSelect={(_, d) => { if (d.optionValue) setModel(d.optionValue); }}>
                  {models.map((m) => <Option key={m} value={m}>{m}</Option>)}
                </Combobox>
              </Field>
              <Field label="Effort">
                <Dropdown value={EFFORTS.find((x) => x.id === effort)?.label ?? effort} selectedOptions={effort ? [effort] : []} placeholder="Not set" aria-label="Effort"
                  onOptionSelect={(_, d) => setEffort(d.optionValue ?? '')} style={{ minWidth: 150 }}>
                  {EFFORTS.map((x) => <Option key={x.id} value={x.id}>{x.label}</Option>)}
                </Dropdown>
              </Field>
              <Button appearance="primary" disabled={!changed} onClick={() => setPending(change)} data-testid="settings-preview">Preview change…</Button>
              {(changed || !modelOk) && <Button appearance="subtle" onClick={() => { setModel(cur?.model ?? ''); setEffort(cur?.effortLevel ?? ''); }}>Reset</Button>}
            </div>
            {!modelOk && <Text size={200} style={{ color: TEXT.error }}>A model is an alias (opus, sonnet…) or a model id like claude-opus-5-5: letters, digits, dot, dash.</Text>}
            <Text size={200} className={u.muted}>Your Claude Code defaults (~/.claude/settings.json).</Text>
            <div className={s.two}>
              <Field label="Permission mode"><div><Badge appearance="filled" color="brand">{modeLabel(perms.defaultMode)}</Badge></div></Field>
              <Field label="Status line">{cur?.statusLine ? <Code>{cur.statusLine}</Code> : <Text size={200} className={u.muted}>Not set</Text>}</Field>
              <Field label={`Allowed without asking (${perms.allow?.length ?? 0})`}><Chips items={perms.allow ?? []} color="success" mono /></Field>
              <Field label={`Always refused (${perms.deny?.length ?? 0})`}><Chips items={perms.deny ?? []} color="danger" mono /></Field>
              <Field label={`Hooks (${hooks.reduce((a, h) => a + (h.count ?? 0), 0)} on ${hooks.length} events)`}>
                <div className={u.chips}>
                  {hooks.length === 0 ? <Text size={200} className={u.muted}>None</Text>
                    : hooks.map((h) => <Badge key={h.event} appearance="tint" color="important">{h.event}{h.count > 1 ? ` ×${h.count}` : ''}</Badge>)}
                </div>
              </Field>
              <Field label={`Environment (${cur?.envNames?.length ?? 0})`}>
                <div className={u.chips}>
                  {(cur?.envNames ?? []).length === 0 ? <Text size={200} className={u.muted}>None</Text>
                    : (cur?.envNames ?? []).map((n) => (
                      <Tooltip key={n} content="Value hidden" relationship="description">
                        <Badge appearance="outline" color="informative" icon={<LockClosed12Regular />}>{n} = ••••</Badge>
                      </Tooltip>
                    ))}
                </div>
              </Field>
            </div>
          </>
        )}
      </Card>
      {pending && (
        <ApplyDialog title="Change Claude Code defaults" applyLabel="Apply"
          preview={{ url: `${API.claude}/settings/preview`, body: pending }} applyUrl={`${API.claude}/settings/apply`}
          onClose={(applied) => { setPending(null); if (applied) onChanged(); }} />
      )}
    </>
  );
}
