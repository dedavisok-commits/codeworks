import { useMemo, useState } from 'react';
import { Button, Text, Input } from '@fluentui/react-components';
import { Note20Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import type { SessionView, CwEvent } from '../../lib/types';
import { ago } from '../parts/actions';
import { useStyles } from './styles';
import { SlotBoundary, useSlotEntries } from '../../features/Slot';

// Waiting On You's events take its window's wine colour (VIEWS.waitingonyou).
const KEY_KINDS = new Set(['prompt', 'errors_marked', 'cw_session_launch', 'cw_helper_closed', 'cw_session_failed', 'cw_launch_skip', 'cw_launch_conflict', 'session_start', 'session_end', 'commit', 'pre_compact', 'post_compact', 'stop_failure', 'tool_failure', 'note', 'agents_state', 'permission_request', 'permission_denied', 'config_change', 'subagent_start', 'board_opened', 'ask_claude_added', 'ask_claude_answered', 'waiting_on_you_added', 'waiting_on_you_answered', 'artifact_published']);
const KIND_COLOR: Record<string, string> = { prompt: '#2563eb', errors_marked: '#16a34a', note: '#db2777', commit: '#16a34a', tool_failure: '#dc2626', stop_failure: '#dc2626', permission_request: '#d97706', permission_denied: '#dc2626', config_change: '#d97706', subagent_start: '#4f46e5', ask_claude_added: '#7c3aed', ask_claude_answered: '#7c3aed', waiting_on_you_added: '#881337', waiting_on_you_answered: '#881337', artifact_published: '#57534e' };

// CodeWorks' own write of Claude Code's settings (ConfigChange marked by_codeworks) is not a milestone of the session.
const byCodeworks = (e: CwEvent) => e.kind === 'config_change' && !!(e.payload as { by_codeworks?: unknown } | null)?.by_codeworks;

export function TimelineView({ session }: { session: SessionView }) {
  const s = useStyles();
  const events = useApp((a) => a.events);
  const [note, setNote] = useState('');
  // Features draw the rows of the event kinds they name (slot timeline.row), and those kinds are listed too.
  const rowEntries = useSlotEntries('timeline.row');
  const extraKinds = useMemo(() => new Set(rowEntries.flatMap((x) => x.kinds ?? [])), [rowEntries]);
  const rows = useMemo(() => events.filter((e: CwEvent) => e.session_id === session.id && (KEY_KINDS.has(e.kind) || extraKinds.has(e.kind)) && !byCodeworks(e)).slice(-200).reverse(), [events, session.id, extraKinds]);
  const add = async () => { if (!note.trim()) return; await api('/api/notes', { body: { text: note.trim(), session: session.id } }); setNote(''); };
  return (
    <div className={s.pad}>
      <div style={{ display: 'flex', gap: 6 }}>
        <Input value={note} onChange={(_, d) => setNote(d.value)} placeholder="Pin a note to this session…" style={{ flex: 1 }} onKeyDown={(e) => e.key === 'Enter' && void add()} contentBefore={<Note20Regular />} />
        <Button onClick={() => void add()} disabled={!note.trim()}>Pin</Button>
      </div>
      {rows.length === 0 && <Text className={s.muted}>Prompts, commits, errors and notes for this session appear here.</Text>}
      {rows.map((e) => {
        const own = rowEntries.find((x) => x.kinds?.includes(e.kind));
        if (own) return (
          <div key={e.id} role="group" aria-label={`${own.label}, from ${own.title}`} data-slot="timeline.row" data-feature={own.feature}>
            <SlotBoundary title={own.title}><own.render session={session} event={e} /></SlotBoundary>
          </div>
        );
        return (
          <div key={e.id} className={s.item}>
            <span style={{ width: 10, height: 10, borderRadius: 5, background: KIND_COLOR[e.kind] ?? '#94a3b8', flexShrink: 0, marginTop: 4 }} />
            <div><Text size={200} className={s.muted}>{ago(e.ts)}</Text><Text block>{e.summary}</Text></div>
          </div>
        );
      })}
    </div>
  );
}

export default TimelineView;
