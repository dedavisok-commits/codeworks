import { useState } from 'react';
import { Button } from '@fluentui/react-components';
import type { SessionView } from '../../../lib/types';
import type { DiagramKind } from './model/types';
import DrawFromCodeDialog from './DrawFromCodeDialog';
import { buildBuildFromDiagramPrompt, buildDrawFromCodePrompt, sendToClaude, type DrawFromCodeInput } from './prompts';

/**
 * The Flowchart window's two Claude buttons: "Draw this from the code" and "Build from this diagram". Both put a message
 * in the worksheet session's Up next list, so it goes as soon as the session is free.
 */

export const NO_SESSION_TIP = 'Start or open a Claude session in this project to use this.';

/** A session that can take an Up next job: it has a terminal and hasn't ended. */
export const sessionIsRunning = (s: SessionView | null): s is SessionView => !!s && !!s.tmux && s.status !== 'done';

export interface ClaudeButtonsProps {
  session: SessionView | null;
  /** The project folder (absolute). */
  project: string;
  /** The open diagram's name; null from the list, where Draw makes a new diagram. */
  name: string | null;
  kind: DiagramKind | null;
  /** Saves pending edits first; false means don't send. */
  flush(): Promise<boolean>;
  onSent(msg: string): void;
}

export function ClaudeButtons({ session, project, name, kind, flush, onSent }: ClaudeButtonsProps) {
  const [drawing, setDrawing] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = sessionIsRunning(session);
  const tip = live ? undefined : NO_SESSION_TIP;

  const send = async (text: string) => {
    if (!live) throw new Error(NO_SESSION_TIP);
    const { jobId } = await sendToClaude(session.id, text);
    onSent(`Sent to Claude: it starts when the session is free (Up next ${jobId})`);
  };

  const draw = async (input: DrawFromCodeInput) => {
    await send(buildDrawFromCodePrompt(input)); // a failure shows in the dialog, which stays open with what was typed
  };

  const build = async () => {
    if (!name || busy) return;
    setBusy(true);
    try {
      if (!(await flush())) { onSent("Couldn't send: this diagram isn't saved yet. Claude would read an older version, so nothing was sent. See the note above."); return; }
      await send(buildBuildFromDiagramPrompt({ project, name }));
    } catch (e) { onSent(`Couldn't send: ${(e as Error).message}`); }
    finally { setBusy(false); }
  };

  return (
    <>
      <span title={tip} style={{ display: 'inline-flex' }}>
        <Button size="small" disabled={!live} onClick={() => setDrawing(true)}>Draw this from the code</Button>
      </span>
      {name && (
        <span title={tip} style={{ display: 'inline-flex' }}>
          <Button size="small" disabled={!live || busy} onClick={() => void build()}>Build from this diagram</Button>
        </span>
      )}
      {drawing && (
        <DrawFromCodeDialog project={project} currentName={name} currentKind={kind} onClose={() => setDrawing(false)} onSend={draw} />
      )}
    </>
  );
}

export default ClaudeButtons;
