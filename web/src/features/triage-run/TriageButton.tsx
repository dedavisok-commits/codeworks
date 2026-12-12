import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Badge, Button, Tooltip } from '@fluentui/react-components';
import { AlertUrgent20Regular } from '@fluentui/react-icons';
import { api } from '../../lib/api';
import { forYou } from '../../lib/testRuns';
import { useApp } from '../../store/app';
import { typing } from '../../shell/Shortcuts';
import { WAITING_CHANGED } from '../../win/parts/askClaude';
import { cleanState, sessionCleared } from '../../win/parts/waiting';
import { KEY_KEEPERS } from '../do-anything/keys';
import { liveOnes } from './order';
import TriageRun from './TriageRun';
import { singleKeysOff } from '../../lib/a11yPrefs';

/** How long after G the next key still belongs to Shortcuts' "G then T" (Terminal), so T there is not also a Triage Run. */
const G_WINDOW_MS = 1500;

/**
 * Which stopped sessions the person cleared from Needs you (`sessionsCleared` of GET /api/waiting). Asked only when the set of
 * sessions stopped on the person changes, and when the lists are refreshed or something is cleared: no timer of its own.
 */
function useCleared(sessions: ReadonlyArray<{ id: string; status: string; since: number; needs?: { at?: number } }>): Record<string, number> {
  const [cleared, setCleared] = useState<Record<string, number>>({});
  const stopped = sessions.filter((v) => v.status === 'needs_input').map((v) => `${v.id}:${v.since}`).sort().join(',');
  const seq = useRef(0);
  useEffect(() => {
    if (!stopped) return;
    // Asked 250 ms after the last call, so a burst of changes (several sessions stopping at once) is one request.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => { const n = ++seq.current; api<unknown>('/api/waiting').then((r) => { if (n === seq.current) setCleared(cleanState(r).sessionsCleared); }).catch(() => undefined); };
    const ask = () => { clearTimeout(timer); timer = setTimeout(run, 250); };
    ask();
    window.addEventListener('cw-refresh', ask);
    window.addEventListener(WAITING_CHANGED, ask);
    return () => { clearTimeout(timer); window.removeEventListener('cw-refresh', ask); window.removeEventListener(WAITING_CHANGED, ask); };
  }, [stopped]);
  return cleared;
}

/**
 * Triage Run's part of the top bar (slot topbar.item): a button (with how many sessions are stopped on you), the
 * T key, and the 'cw-triage' event, any of which starts the walk. They exist only while the feature is on (a slot draws only
 * the entries of features that are on). T follows the one-key shortcuts' rules: not while typing in a box, a terminal or a
 * dialog, and not as the second key of G then T. Starting a walk answers nothing and sends nothing.
 */
export default function TriageButton() {
  const [open, setOpen] = useState(false);
  const was = useRef<HTMLElement | null>(null);
  const sessions = useApp((a) => a.sessions);
  const showHidden = useApp((a) => a.showHidden);
  const cleared = useCleared(sessions);
  // The same sessions the walk starts with (order.ts buildStops): live, not hidden or test, not cleared from Needs you.
  const waiting = useMemo(
    () => forYou(liveOnes(sessions)).filter((v) => v.status === 'needs_input' && !(v.host && v.hostDown) && !sessionCleared(v, cleared)).length,
    [sessions, showHidden, cleared],
  );

  const show = () => { was.current = document.activeElement as HTMLElement | null; setOpen(true); };
  const hide = (restore = true) => { setOpen(false); const el = was.current; was.current = null; if (restore) setTimeout(() => el?.isConnected && el.focus?.(), 0); };

  useEffect(() => {
    let lastG = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || typing(e.target) || singleKeysOff()) return;
      // A design board (Excalidraw's Text tool is T), and the other places that keep their keys (do-anything/keys.ts).
      if ((e.target as HTMLElement | null)?.closest?.(KEY_KEEPERS)) return;
      const k = e.key.toLowerCase();
      if (k === 'g') { lastG = Date.now(); return; }
      if (k !== 't' || e.repeat || e.shiftKey) return;
      if (lastG && Date.now() - lastG < G_WINDOW_MS) { lastG = 0; return; } // G then T is Terminal
      if (open) return;
      e.preventDefault();
      show();
    };
    const onEvent = () => { if (!open) show(); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('cw-triage', onEvent);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('cw-triage', onEvent); };
  }, [open]);

  return (
    <>
      <Tooltip content={waiting ? `Triage Run: walk through what is waiting on you (${waiting}). Key: T` : 'Triage Run: walk through what is waiting on you. Key: T'} relationship="label">
        <Button size="small" appearance="subtle" icon={<AlertUrgent20Regular />} aria-keyshortcuts="T" data-testid="triage-button" onClick={() => (open ? hide() : show())}>
          {waiting > 0 && <Badge appearance="filled" color="warning" size="small" data-testid="triage-count">{waiting}</Badge>}
        </Button>
      </Tooltip>
      {open && createPortal(<TriageRun onClose={hide} />, document.body)}
    </>
  );
}
