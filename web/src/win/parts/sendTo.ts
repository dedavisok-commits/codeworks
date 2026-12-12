import type { SessionView } from '../../lib/types';
import { openTerminal } from '../../layout/dock';
import { sessionLabel } from '../Shell';
import { useApp } from '../../store/app';
import { useWorkbook } from '../workbook';
import { SCREEN } from '../screens/protocol';
import { putInMessageBox, typeable } from './messageBox';

/**
 * "Send to" beside a code block's Copy button in the Conversation window: the block goes into another session's
 * message box, unsent, and CodeWorks switches to that session's worksheet so the owner reads it and presses Send himself.
 * It uses the same helper as Fix with Claude (putInMessageBox), and like Fix with Claude it leaves a session that is
 * waiting on the owner's answer alone.
 */

export interface SendGroup { project: string; sessions: SessionView[] }

/** A session's project as the menu shows it. */
const projectOf = (x: SessionView) => x.project || 'No project';

/**
 * The sessions a block can go to: every session running in CodeWorks (as Fix with Claude lists them) except the one
 * the block is in, grouped by project: the block's own project first, then the others A to Z, each session A to Z.
 */
export function sendTargets(sessions: SessionView[], from: { id: string; project: string }): SendGroup[] {
  const groups = new Map<string, SessionView[]>();
  for (const x of sessions) {
    if (!x.tmux || x.status === 'done' || x.id === from.id) continue;
    if (x.hidden && !useApp.getState().showHidden) continue; // a hidden session isn't offered
    const p = projectOf(x);
    groups.set(p, [...(groups.get(p) ?? []), x]);
  }
  const own = from.project || 'No project';
  return [...groups.entries()]
    .sort(([a], [b]) => (a === own ? -1 : b === own ? 1 : a.localeCompare(b)))
    .map(([project, list]) => ({ project, sessions: [...list].sort((a, b) => sessionLabel(a).localeCompare(sessionLabel(b))) }));
}

export interface SendResult { ok: boolean; text: string }

/**
 * Put the block in the session's message box (never sent) and switch to its worksheet. Control characters in the block
 * (an ESC sequence copied from tool output, say) are taken out on the way (putInMessageBox): typed, they would act as keys.
 */
export async function sendBlock(to: SessionView, text: string): Promise<SendResult> {
  const name = sessionLabel(to);
  if (!typeable(text).trim()) return { ok: false, text: `That block holds nothing that can be typed, so nothing was put in ${name}.` };
  if (!to.tmux || to.status === 'done') return { ok: false, text: `${name} isn't running in CodeWorks any more, so nothing was put there.` };
  // As Fix with Claude: text typed while Claude is asking something would end up as the answer.
  if (to.status === 'needs_input') return { ok: false, text: `${name} is waiting for your answer. Answer it first, then send this.` };
  if (to.host && to.hostDown) return { ok: false, text: `${name}'s box can't be reached right now, so nothing was put there.` };
  // No tab for it in this window yet: add one in the background first, so the block goes into its message box (its
  // saved draft, which the box loads when the tab shows) instead of Claude's input line in the terminal.
  const wb = useWorkbook.getState();
  if (SCREEN === 1 && !wb.sheets.some((x) => x.sessionId === to.id)) {
    await wb.open({ sessionId: to.id, tmux: to.tmux, cwd: to.cwd }, { activate: false });
  }
  let where: Awaited<ReturnType<typeof putInMessageBox>>;
  try { where = await putInMessageBox(to, text); } catch (e) { return { ok: false, text: (e as Error).message }; }
  openTerminal(to.tmux);
  return {
    ok: true,
    text: where === 'terminal' ? `Typed into ${name}'s input line in its terminal (not sent). Press Enter there to send.`
      : `In ${name}'s message box, not sent. Read it there and press Send.`,
  };
}
