import type { SessionView } from '../../lib/state.js';
import type { ParsedPrompt } from '../../lib/prompt.js';
import { SCREEN_PROMPT } from '../sessions.js';
import type { ScreenWatchOptions } from './screenWatch.js';
import { HostUnreachable } from './ssh.js';
import type { BoxTmuxes } from './tmux.js';

/** What the screen watch needs of Sessions (services/sessions.ts). */
export interface ScreenWatchSessions {
  list(): SessionView[];
  get(id: string): SessionView | undefined;
  /** The box a tmux session is mapped to (undefined: this server, or a name CodeWorks doesn't know). */
  hostOf(tmuxName: string): string | undefined;
  applyScreenPrompt(sessionId: string, prompt: ParsedPrompt | null): void;
}

/**
 * The box sessions' screen watch (remote/screenWatch.ts), wired to Sessions: it reads every live session on a box whose
 * box answered at the last check (hostDown not set) and whose tmux name is mapped to that same box, through that box's
 * own tmux (`boxes`, the boxes' RemoteTmux over their SshBox). A read never goes to this server's tmux: a view naming a
 * box whose tmux name isn't mapped to it is not read at all, and a box off the list throws HostUnreachable. Each change
 * of question, and each read that disagrees with what the worksheet shows (screenWatch.ts `shown`), goes to
 * Sessions.applyScreenPrompt. This server's sessions are never listed: their hooks say when a prompt is open.
 */
export function screenWatchFor(sessions: ScreenWatchSessions, boxes: Pick<BoxTmuxes, 'tmux'>, intervalMs?: number): ScreenWatchOptions {
  return {
    list: () => sessions.list()
      .filter((v) => !!v.host && !!v.tmux && !v.hostDown && v.status !== 'done' && v.status !== 'failed' && sessions.hostOf(v.tmux) === v.host)
      .map((v) => ({ id: v.id, tmux: v.tmux!, host: v.host! })),
    screen: async (tmux, host) => {
      // Mapped elsewhere since the list was made: not this box's to read (a plain error skips it this round).
      if (sessions.hostOf(tmux) !== host) throw new Error(`${tmux} is not a session on ${host}`);
      const t = boxes.tmux(host);
      if (!t) throw new HostUnreachable(host, 'that box is not on the box list');
      return await t.screen(tmux);
    },
    onChange: (id, prompt) => sessions.applyScreenPrompt(id, prompt),
    shown: (id) => sessions.get(id)?.needs?.kind === SCREEN_PROMPT,
    ...(intervalMs !== undefined ? { intervalMs } : {}),
  };
}
