import { Text, Badge } from '@fluentui/react-components';
import type { SlotProps } from '../types';
import { duration } from '../../win/parts/actions';
import { GOAL_LIMIT, NEWER_NOTE, RUN_LIMIT, hasContent, runTitle, type Saved } from './text';
import { useWorkflows } from './useWorkflows';

const muted = { opacity: 0.75 } as const;

function SavedList({ title, items }: { title: string; items: Saved[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <Text size={200} style={muted}>{title}</Text>
      <ul style={{ margin: '2px 0 0', paddingLeft: 18 }}>
        {items.map((w) => (
          <li key={w.file} data-testid="saved-workflow"><Text size={200}>{w.name || w.file}{w.description ? <span style={muted}>: {w.description}</span> : null}</Text></li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Status & helpers window, a section of its own (slot status.section): the session's running workflows, its /goal condition and
 * its saved workflows. Draws nothing when there is none of them. It only shows; there is no Pause or Stop here.
 */
export default function WorkflowsSection({ session }: SlotProps['status.section']) {
  const a = useWorkflows(session.id, `${session.status}|${session.subagents.length}`);
  if (a && !a.readable && a.why) return <Text size={100} style={muted} data-testid="workflows-why">{a.why}</Text>;
  if (!a || !hasContent(a)) return a?.goalNote ? <Text size={100} style={muted} data-testid="workflows-note">{a.goalNote}</Text> : null;
  return (
    <section aria-label="Workflows and goal" data-testid="workflows-section" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <Text weight="semibold">Workflows and goal</Text>
      {a.runs.length > 0 && (
        <>
          <Text size={200} style={muted}>Running workflows ({a.runs.length})</Text>
          {a.runs.map((r) => (
            <div key={r.id} data-testid="workflow-row">
              <Text weight="semibold" size={200}>{runTitle(r)}</Text> <Badge appearance="tint" color="important">{r.status || 'running'}</Badge>{' '}
              <Text size={200} style={muted}>{r.since ? `listed for ${duration(r.since)}` : 'listed at the last turn end'}</Text>
              {r.description && <Text block size={200}>{r.description}</Text>}
            </div>
          ))}
          <Text block size={100} style={muted}>{RUN_LIMIT}</Text>
        </>
      )}
      {a.goal && (
        <div data-testid="goal-card">
          <Text size={200} style={muted}>Goal last set{a.goal.setAt ? ` ${duration(a.goal.setAt)} ago` : ''}; it may already be met</Text>
          <Text block size={200}>{a.goal.condition}</Text>
          <Text block size={100} style={muted}>{GOAL_LIMIT}</Text>
          {a.compat === 'newer' && <Text block size={100} style={muted}>{NEWER_NOTE}</Text>}
        </div>
      )}
      {!a.goal && a.goalNote && <Text block size={100} style={muted} data-testid="workflows-note">{a.goalNote}</Text>}
      {a.saved.note && <Text block size={100} style={muted}>{a.saved.note}</Text>}
      <SavedList title="Saved workflows in this project" items={a.saved.project} />
      <SavedList title="Saved workflows for this account" items={a.saved.personal} />
    </section>
  );
}
