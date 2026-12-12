import { useState } from 'react';
import { Button, Field, Input, Select, Switch, Text, Textarea, Tooltip, makeStyles, tokens } from '@fluentui/react-components';
import { Delete16Regular } from '@fluentui/react-icons';
import type { DEdge, DNode, Diagram, EditOp, EditResult, ErEnd, NodeShape } from './model/types';
import { ARROW_CHOICES, ER_END_CHOICES, UNLABELLED_SHAPES, pickerShapes, shapeName, thingName } from './shapes';
import { attributeText } from './layout';

/**
 * The Flowchart canvas's side panel: the settings of whatever is selected,
 * in plain words. Text boxes save when you press Enter or click away, so one change is one step in Undo.
 */

const useStyles = makeStyles({
  root: { display: 'flex', flexDirection: 'column', gap: '12px', padding: '12px', overflowY: 'auto', height: '100%', boxSizing: 'border-box', minWidth: 0, background: tokens.colorNeutralBackground2, borderLeft: `1px solid ${tokens.colorNeutralStroke2}` },
  head: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' },
  muted: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, lineHeight: '1.4' },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200 },
  ends: { display: 'grid', gap: '8px' },
});

export interface InspectorProps {
  diagram: Diagram;
  nodeIds: string[];
  edgeIds: string[];
  onEdit: (op: EditOp) => EditResult | undefined;
  onDelete: () => void;
}

function TextField({ label, value, onSave, disabled, hint, ariaLabel, canBeEmpty }: { label: string; value: string; onSave: (v: string) => void; disabled?: boolean; hint?: string; ariaLabel?: string; canBeEmpty?: boolean }) {
  const [v, setV] = useState(value);
  const save = () => { if (v !== value && (canBeEmpty || v.trim() !== '')) onSave(v); else setV(value); };
  return (
    <Field label={label} hint={hint}>
      <Input value={v} disabled={disabled} aria-label={ariaLabel ?? label} onChange={(_, d) => setV(d.value)} onBlur={save}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); save(); } else if (e.key === 'Escape') { setV(value); } }} />
    </Field>
  );
}

function TextAreaField({ label, value, onSave, hint, placeholder, ariaLabel, rows }: { label: string; value: string; onSave: (v: string) => void; hint?: string; placeholder?: string; ariaLabel?: string; rows?: number }) {
  const [v, setV] = useState(value);
  return (
    <Field label={label} hint={hint}>
      <Textarea value={v} rows={rows ?? 5} resize="vertical" placeholder={placeholder} aria-label={ariaLabel ?? label} onChange={(_, d) => setV(d.value)}
        onBlur={() => { if (v !== value) onSave(v); }} onKeyDown={(e) => e.stopPropagation()} />
    </Field>
  );
}

function NodeInspector({ diagram, node, onEdit }: { diagram: Diagram; node: DNode; onEdit: InspectorProps['onEdit'] }) {
  const s = useStyles();
  const kind = diagram.kind;
  const special = node.shape === 'start' || node.shape === 'end';
  const shapes = pickerShapes(kind);
  const options: NodeShape[] = shapes.includes(node.shape) ? shapes : [node.shape, ...shapes];
  return (
    <>
      <Text size={200} className={s.muted}>{thingName(kind, node.shape)} <span className={s.mono}>{node.id}</span></Text>
      {!UNLABELLED_SHAPES.has(node.shape) && (
        <TextField key={`l:${node.id}:${node.label}`} label={kind === 'er' ? 'Table name' : 'Label'} value={node.label} onSave={(label) => onEdit({ op: 'setLabel', id: node.id, label })} hint="Press Enter to save." />
      )}
      {!special && kind !== 'er' && (
        <Field label="Shape">
          <Select value={node.shape} aria-label="Shape" onChange={(_, d) => onEdit({ op: 'setShape', id: node.id, shape: d.value as NodeShape })}>
            {options.map((sh) => <option key={sh} value={sh}>{shapeName(kind, sh)}</option>)}
          </Select>
        </Field>
      )}
      {special && <Text className={s.muted}>This is the {node.shape === 'start' ? 'start' : 'end'} marker of the state diagram. Draw arrows from or to it.</Text>}
      {kind === 'er' && (
        <TextAreaField key={`a:${node.id}:${(node.attributes ?? []).map(attributeText).join('\n')}`} label="Columns" ariaLabel="Columns" value={(node.attributes ?? []).map(attributeText).join('\n')}
          hint="One column per line, like: string name   or   int id PK" placeholder={'int id PK\nstring name'}
          onSave={(v) => onEdit({ op: 'setAttributes', id: node.id, lines: v.split('\n').map((l) => l.trim()).filter(Boolean) })} />
      )}
      {kind === 'state' && node.shape === 'state' && (
        <TextAreaField key={`d:${node.id}:${node.description ?? ''}`} label="Description" ariaLabel="Description" value={node.description ?? ''} rows={3}
          hint="Extra text shown under the state's name." onSave={(description) => onEdit({ op: 'setDescription', id: node.id, description })} />
      )}
    </>
  );
}

function EdgeInspector({ diagram, edge, onEdit }: { diagram: Diagram; edge: DEdge; onEdit: InspectorProps['onEdit'] }) {
  const s = useStyles();
  const kind = diagram.kind;
  const name = (id: string) => diagram.nodes.find((n) => n.id === id)?.label ?? id;
  const flow = kind === 'flowchart' || kind === 'screenflow';
  const known = ARROW_CHOICES.some((c) => c.value === edge.arrow);
  return (
    <>
      <Text size={200} className={s.muted}>Arrow from <b>{name(edge.from)}</b> to <b>{name(edge.to)}</b></Text>
      <TextField key={`el:${edge.id}:${edge.label}`} label={kind === 'er' ? 'What the link says' : 'Label'} value={edge.label} canBeEmpty={kind !== 'er'} hint={kind === 'er' ? 'A short verb, like: places' : 'Text written on the arrow. Press Enter to save.'}
        onSave={(label) => onEdit({ op: 'setEdgeLabel', edge: edge.id, label })} />
      {flow && (
        <Field label="Arrow style">
          <Select value={edge.arrow} aria-label="Arrow style" onChange={(_, d) => onEdit({ op: 'setEdgeArrow', edge: edge.id, arrow: d.value as Exclude<typeof edge.arrow, 'other'> })}>
            {!known && <option value={edge.arrow} disabled>{edge.arrow === 'invisible' ? 'Hidden link' : `Other (${edge.rawArrow}), kept as written`}</option>}
            {ARROW_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.name}</option>)}
          </Select>
        </Field>
      )}
      {kind === 'er' && edge.er && (
        <div className={s.ends}>
          <Field label={`How many "${name(edge.from)}"`} hint="on this side of the link">
            <Select value={edge.er.fromEnd} aria-label={`How many ${name(edge.from)}`} onChange={(_, d) => onEdit({ op: 'setErEnds', edge: edge.id, er: { ...edge.er!, fromEnd: d.value as ErEnd } })}>
              {ER_END_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label={`How many "${name(edge.to)}"`} hint="on this side of the link">
            <Select value={edge.er.toEnd} aria-label={`How many ${name(edge.to)}`} onChange={(_, d) => onEdit({ op: 'setErEnds', edge: edge.id, er: { ...edge.er!, toEnd: d.value as ErEnd } })}>
              {ER_END_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.name}</option>)}
            </Select>
          </Field>
          <Tooltip content="On: a solid line, the related row cannot exist without this one. Off: a dotted line." relationship="description">
            <Switch checked={edge.er.identifying} label="Must exist (solid line)" onChange={(_, d) => onEdit({ op: 'setErEnds', edge: edge.id, er: { ...edge.er!, identifying: d.checked } })} />
          </Tooltip>
        </div>
      )}
    </>
  );
}

export default function Inspector({ diagram, nodeIds, edgeIds, onEdit, onDelete }: InspectorProps) {
  const s = useStyles();
  const nodes = nodeIds.map((id) => diagram.nodes.find((n) => n.id === id)).filter((n): n is DNode => !!n);
  const edges = edgeIds.map((id) => diagram.edges.find((e) => e.id === id)).filter((e): e is DEdge => !!e);
  const total = nodes.length + edges.length;
  const one = total === 1;

  return (
    <aside className={s.root} aria-label="Inspector" data-testid="fc-inspector">
      <div className={s.head}>
        <Text weight="semibold">{one ? (nodes.length ? thingName(diagram.kind, nodes[0].shape) : 'Arrow') : `${total} selected`}</Text>
        {total > 0 && (
          <Tooltip content={total === 1 ? 'Delete this (or press Delete)' : 'Delete all selected (or press Delete)'} relationship="label">
            <Button size="small" appearance="subtle" icon={<Delete16Regular />} onClick={onDelete} />
          </Tooltip>
        )}
      </div>
      {one && nodes.length === 1 && <NodeInspector diagram={diagram} node={nodes[0]} onEdit={onEdit} />}
      {one && edges.length === 1 && <EdgeInspector diagram={diagram} edge={edges[0]} onEdit={onEdit} />}
      {total > 1 && <Text className={s.muted}>Press Delete to remove everything selected, or click one thing to change its settings.</Text>}
    </aside>
  );
}
