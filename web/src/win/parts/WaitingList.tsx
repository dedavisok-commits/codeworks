import { Badge, Button, Text, Tooltip, tokens } from '@fluentui/react-components';
import { Dismiss16Regular } from '@fluentui/react-icons';
import type { SessionView } from '../../lib/types';
import { openSheet } from './actions';
import { useApp } from '../../store/app';
import { projectOfCwd } from './folderBrowser';
import { useWonFocus } from './waitingOnYou';
import { sessionLabel } from '../Shell';
import { KIND_LABEL, sinceHow, targetOf, waitedText, whereText, type WaitingItem, type WaitingKind } from './waiting';
import { useWorkbook, type ViewKind } from '../workbook';

/**
 * The rows Home's Needs you shows under the sessions stopped on a question (parts/waiting.ts): one per Ask Claude
 * answer not seen yet, checklist step and PLAN.md item that wait on the owner, error that came back, and open Waiting On You
 * task, and each console job waiting for his approval. A row says what it is, where and how long it has waited (point at the time for how that was worked out); a click
 * opens the window that shows it, and its X clears it (`onClear`: it stays off Home until it happens again). Nothing here
 * ticks, accepts or marks anything.
 */

// A task is 'warning' (amber) and a console job 'severe' (orange): the colours the other kinds don't use.
const COLOR: Record<WaitingKind, 'brand' | 'informative' | 'important' | 'danger' | 'warning' | 'severe'> = {
  answer: 'brand',
  step: 'informative',
  plan: 'important',
  error: 'danger',
  task: 'warning',
  console: 'severe',
  fuel: 'danger',
  risk: 'severe',
  desk: 'brand',
};

/** Open the session's worksheet with this window in front (the Workbook page's ensureWindow), or this window in the worksheet in front. */
async function openWindow(view: ViewKind, session?: SessionView) {
  if (session) await openSheet({ sessionId: session.id, tmux: session.tmux, cwd: session.cwd });
  else { const { go } = await import('../nav'); go({ page: 'sessions' }); }
  const m = await import('../pages/Workbook');
  m.ensureWindow(view);
}

export default function WaitingList({ items, sessions, now, onClear }: { items: WaitingItem[]; sessions: SessionView[]; now: number; onClear?: (i: WaitingItem) => void }) {
  const sheetsOpen = useWorkbook((w) => w.sheets.length > 0);
  const projects = useApp((a) => a.projects);
  if (!items.length) return null;
  return (
    <div style={{ display: 'grid', gap: 6 }} data-testid="waiting-list">
      {items.map((i) => {
        const t = targetOf(i, sessions, sheetsOpen, projects);
        const own = sessions.find((s) => s.id === i.sessionId);
        const where = whereText(i, own ? sessionLabel(own) : null);
        const session = 'session' in t ? t.session : undefined;
        const go = t.open ? () => {
          // A task: its window folds that task open and scrolls to it.
          const project = i.projectPath ?? (session ? projectOfCwd(projects, session.cwd)?.path : undefined);
          if (t.open === 'waitingonyou' && i.taskId && project) useWonFocus.getState().open(project, i.taskId);
          void openWindow(t.open!, session);
        } : undefined;
        return (
          <div key={i.key} style={{ display: 'flex', alignItems: 'flex-start', gap: 4, minWidth: 0 }}>
          <button type="button" data-testid="waiting-row" data-kind={i.kind} disabled={!go} onClick={go}
            style={{ all: 'unset', boxSizing: 'border-box', display: 'grid', gap: 2, padding: '6px 10px', borderRadius: 8, background: tokens.colorNeutralBackground3, color: tokens.colorNeutralForeground1, cursor: go ? 'pointer' : 'default', minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <Badge appearance="tint" color={COLOR[i.kind]} size="small" style={{ flexShrink: 0 }}>{KIND_LABEL[i.kind]}</Badge>
              <Text size={200} style={{ color: tokens.colorNeutralForeground3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }} data-testid="waiting-where">{where}</Text>
              <Tooltip relationship="description" content={sinceHow(i, now)}>
                <Text size={200} style={{ marginLeft: 'auto', flexShrink: 0, color: tokens.colorNeutralForeground3 }} data-testid="waiting-time">{waitedText(i, now)}</Text>
              </Tooltip>
            </div>
            <Text weight="semibold" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={i.text} data-testid="waiting-text">{i.text}{go ? ' ›' : ''}</Text>
            {!t.open && <Text size={200} style={{ color: tokens.colorNeutralForeground3 }} data-testid="waiting-why">{t.why}</Text>}
          </button>
          {onClear && i.kind !== 'console' && (
            <Tooltip relationship="label" content="Clear: take this off the list. It comes back only if it happens again.">
              <Button size="small" appearance="subtle" icon={<Dismiss16Regular />} aria-label={`Clear: ${i.text}`} data-testid="waiting-clear" onClick={() => onClear(i)} />
            </Tooltip>
          )}
          </div>
        );
      })}
    </div>
  );
}
