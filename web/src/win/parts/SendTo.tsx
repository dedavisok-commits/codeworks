import { useMemo, useState } from 'react';
import { Button, Menu, MenuGroup, MenuGroupHeader, MenuItem, MenuList, MenuPopover, MenuTrigger } from '@fluentui/react-components';
import { Send16Regular } from '@fluentui/react-icons';
import { useApp } from '../../store/app';
import type { SessionView } from '../../lib/types';
import { sessionLabel } from '../Shell';
import { sendBlock, sendTargets, type SendResult } from './sendTo';

/**
 * The "Send to" button beside a code block's Copy button (Conversation window): a menu of the other sessions running in
 * CodeWorks, grouped by project. Picking one puts the block in that session's message box, unsent, and switches to it.
 * What happened (or why nothing did) goes to onNote.
 */
export default function SendToButton({ from, text, onNote, style }: {
  from: SessionView; text: string; onNote: (r: SendResult) => void; style?: React.CSSProperties;
}) {
  const sessions = useApp((a) => a.sessions);
  const groups = useMemo(() => sendTargets(sessions, from), [sessions, from]);
  const [busy, setBusy] = useState(false);
  const pick = async (to: SessionView) => {
    setBusy(true);
    try { onNote(await sendBlock(to, text)); } finally { setBusy(false); }
  };
  return (
    <Menu>
      <MenuTrigger disableButtonEnhancement>
        <Button size="small" appearance="subtle" icon={<Send16Regular />} disabled={busy} data-testid="send-to-button"
          title="Put this block in another session's message box (not sent) and switch to it" style={{ minWidth: 0, ...style }}>
          Send to
        </Button>
      </MenuTrigger>
      <MenuPopover>
        <MenuList data-testid="send-to-menu">
          {groups.length === 0 ? <MenuItem disabled>No other session is running in CodeWorks</MenuItem>
            : groups.map((g) => (
              <MenuGroup key={g.project}>
                <MenuGroupHeader>{g.project}</MenuGroupHeader>
                {g.sessions.map((x) => (
                  <MenuItem key={x.id} data-testid="send-to-item" onClick={() => void pick(x)}
                    secondaryContent={x.status === 'needs_input' ? 'waiting for you' : x.host && x.hostDown ? "box can't be reached" : undefined}>
                    {sessionLabel(x)}
                  </MenuItem>
                ))}
              </MenuGroup>
            ))}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
}
