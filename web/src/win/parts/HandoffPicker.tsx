import { useEffect, useState } from 'react';
import {
  Button, Text, Spinner, MessageBar, MessageBarBody, makeStyles, tokens, Dialog, DialogSurface, DialogBody, DialogTitle, DialogContent, DialogActions,
} from '@fluentui/react-components';
import { api } from '../../lib/api';
import { ago } from './actions';
import { fileName } from './handoff';

/**
 * A handoff file a session wrote with the Conversation window's Handoff button (server/src/routes/handoffs.ts). `from`:
 * the session CodeWorks asked to write this very file, when it still remembers it.
 */
export interface Handoff { path: string; folder: string; project?: string; at: number; title: string; from?: string }

export { fromHandoffPrompt } from './handoff';

const useStyles = makeStyles({
  list: { display: 'grid', gap: '6px', maxHeight: 'calc(60dvh / var(--cw-scale, 1))', overflowY: 'auto' },
  item: { display: 'grid', gridTemplateColumns: '1fr auto', gap: '4px 12px', alignItems: 'center', padding: '8px 10px', borderRadius: '8px', border: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2 },
  title: { fontWeight: 600 },
  meta: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
  text: {
    margin: 0, padding: '8px 10px', maxHeight: 'calc(40dvh / var(--cw-scale, 1))', overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200, background: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: '6px',
  },
});

/** Show: a handoff's text as Claude wrote it (plain Markdown), read through GET /api/handoffs/file. */
export function HandoffText({ path }: { path: string }) {
  const s = useStyles();
  const [r, setR] = useState<{ text: string; truncated: boolean } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setR(null); setError('');
    api<{ text: string; truncated: boolean }>(`/api/handoffs/file?path=${encodeURIComponent(path)}`)
      .then((x) => { if (live) setR(x); }).catch((e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [path]);
  if (error) return <Text size={200} data-testid="handoff-text-error" style={{ color: tokens.colorPaletteRedForeground1 }}>Couldn't read the handoff: {error}</Text>;
  if (!r) return <Spinner size="tiny" label="Reading the handoff…" />;
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      <pre className={s.text} data-testid="handoff-text">{r.text}</pre>
      {r.truncated && <Text size={200} className={s.meta}>Only the first 256 KB is shown. Open the file in the Files window for the rest.</Text>}
    </div>
  );
}

/**
 * Home › From handoff: the handoffs sessions wrote, newest first. Show reads one first; Start from this opens New session in its
 * folder with a first message that tells Claude to read it.
 */
export default function HandoffPicker({ onPick, onClose }: { onPick: (h: Handoff) => void; onClose: () => void }) {
  const s = useStyles();
  const [list, setList] = useState<Handoff[] | null>(null);
  const [error, setError] = useState('');
  const [showing, setShowing] = useState('');
  useEffect(() => {
    api<{ handoffs: Handoff[] }>('/api/handoffs').then((r) => setList(r.handoffs)).catch((e: Error) => setError(e.message));
  }, []);
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface style={{ maxWidth: 820 }}>
        <DialogBody>
          <DialogTitle>Start a session from a handoff</DialogTitle>
          <DialogContent>
            {error && <MessageBar intent="error"><MessageBarBody>Couldn't list the handoffs: {error}</MessageBarBody></MessageBar>}
            {!list && !error && <Spinner label="Looking for handoffs…" />}
            {list && list.length === 0 && <Text>No handoffs yet. Press Handoff in a session's Conversation window to write one.</Text>}
            {list && list.length > 0 && (
              <div className={s.list} data-testid="handoff-list">
                {list.map((h) => (
                  <div key={h.path} className={s.item} data-testid="handoff-item">
                    <div>
                      <div className={s.title}>{h.title || fileName(h.path)}</div>
                      <div className={s.meta}>{h.project ?? h.folder} · {ago(h.at)} · {fileName(h.path)}</div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <Button aria-expanded={showing === h.path} onClick={() => setShowing((cur) => (cur === h.path ? '' : h.path))}>{showing === h.path ? 'Hide' : 'Show'}</Button>
                      <Button appearance="primary" onClick={() => onPick(h)}>Start from this</Button>
                    </div>
                    {showing === h.path && <div style={{ gridColumn: '1 / -1' }}><HandoffText path={h.path} /></div>}
                  </div>
                ))}
              </div>
            )}
          </DialogContent>
          <DialogActions><Button onClick={onClose}>Cancel</Button></DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
