import { isTrustPrompt, parsePrompt, stripSidePanel } from '../../lib/prompt.js';
import { HostUnreachable } from './ssh.js';

/**
 * Needs-you for box sessions from their screens (one-way for every box). A box's
 * `claude agents` list only says busy or idle for an interactive session, so a permission or folder-trust question on a
 * box would never show as needs-you. This reads each box session's tmux screen every few seconds, parses it with the same
 * parsePrompt this server uses (keeping only a question that is really open: see openPrompt), and reports only changes:
 * a question that appears, one replaced by another, and the change back to null when it goes.
 *
 * Reading a screen is a command run on the box through its SshBox (the caller's `screen`), so nothing here opens any
 * path from a box back to this server. Per box, its sessions are read one after another, so a box that stopped answering
 * costs one timeout per round: its first HostUnreachable skips the rest of that box until the next round, while every
 * other box goes on. A box whose round is still running when the next one starts is left alone for that round, so a
 * session never has two reads in flight.
 *
 * With `shown` (what the session's worksheet shows now), each read is also compared with the worksheet, not only with
 * the read before: a session the watch has never seen whose worksheet still carries a needs-you raised from its screen
 * (one carried over a CodeWorks restart) while the screen shows no question gets null, and a question that stands while
 * the worksheet doesn't show it (another need, such as a blocked agent or the folder-trust watch, held it back and has
 * since cleared) is sent again every round until it does. Sessions.applyScreenPrompt does nothing for a repeat it
 * can't or needn't act on.
 */

export type ScreenPrompt = ReturnType<typeof parsePrompt>;

export interface ScreenWatchSession { id: string; tmux: string; host: string }

export interface ScreenWatchOptions {
  /** The box sessions to watch now (read every round; a session missing from it is forgotten). */
  list: () => Array<ScreenWatchSession>;
  /** The session's screen as text (tmux capture-pane through its own box's SshBox, `host`). */
  screen: (tmux: string, host: string) => Promise<string>;
  /** The session's question changed: the new one, or null when it is gone. */
  onChange: (id: string, prompt: ScreenPrompt | null) => void;
  /**
   * Whether the session's worksheet shows a needs-you raised from its screen now (left out: only changes between reads
   * are reported, and a session never seen counts as showing none).
   */
  shown?: (id: string) => boolean;
  intervalMs?: number;
}

/** What identifies a question: its wording, its box's context and its answers, not which answer is highlighted. */
export const promptKey = (p: ScreenPrompt | null): string =>
  p && p.choices.length ? JSON.stringify([p.question, p.context, p.choices.map((c) => [c.key, c.label])]) : '';

/**
 * The question that is really open on a screen, or one with no choices. parsePrompt finds the last numbered block with
 * ❯ on it, and that can be one of the owner's own earlier messages echoed as "❯ 1. …" in the conversation: a question only
 * counts when it is the bottom of the screen, by the same test submit.ts's dialogOpen uses (its "Esc to cancel" hint
 * among the last few non-blank lines), or when it is the folder-trust question (whose "Enter to confirm" hint
 * parsePrompt already requires as the screen's last line).
 */
export function openPrompt(screen: string): ScreenPrompt {
  const p = parsePrompt(screen);
  if (!p.choices.length || isTrustPrompt(p)) return p;
  const lines = stripSidePanel(screen).split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim());
  if (p.canCancel && lines.slice(-8).some((l) => /Esc to cancel/i.test(l))) return p;
  return { question: '', context: [], choices: [], canCancel: false, signature: '' };
}

export function startScreenWatch({ list, screen, onChange, shown, intervalMs = 3000 }: ScreenWatchOptions): () => void {
  /** Last key seen per session ('' = no question). A session never seen counts as what its worksheet shows. */
  const last = new Map<string, string>();
  /** Sessions in the latest list: a read that finishes after its session left is dropped. */
  let listed = new Set<string>();
  /** Boxes whose round is still running, and the sessions with a read in flight. */
  const busyHosts = new Set<string>();
  const reading = new Set<string>();
  let stopped = false;

  const report = (id: string, prompt: ScreenPrompt | null) => {
    const key = promptKey(prompt);
    const prev = last.get(id);
    last.set(id, key);
    let onSheet: boolean | undefined;
    try { onSheet = shown?.(id); } catch { onSheet = undefined; }
    // Changed since the read before (never seen: against what the worksheet shows), or the worksheet disagrees with the
    // screen: a question it doesn't show, or a screen-raised needs-you for a question that is gone.
    const changed = prev === undefined ? (key !== '' || onSheet === true) : prev !== key;
    const differs = onSheet !== undefined && (key ? !onSheet : onSheet);
    if (!changed && !differs) return;
    try { onChange(id, key ? prompt : null); } catch { /* a listener's fault never stops the watch */ }
  };

  const runBox = async (sessions: ScreenWatchSession[]) => {
    for (const s of sessions) {
      if (stopped) return;
      if (!listed.has(s.id) || reading.has(s.id)) continue;
      reading.add(s.id);
      try {
        const text = await screen(s.tmux, s.host);
        if (!stopped && listed.has(s.id)) report(s.id, openPrompt(String(text ?? '')));
      } catch (e) {
        if (e instanceof HostUnreachable) return; // the rest of this box waits for the next round
        // Any other failure (the tmux session just ended, a command error): this session is skipped this round.
      } finally {
        reading.delete(s.id);
      }
    }
  };

  const tick = () => {
    if (stopped) return;
    let sessions: ScreenWatchSession[];
    try { sessions = list() ?? []; } catch { return; }
    listed = new Set(sessions.map((s) => s.id));
    for (const id of [...last.keys()]) if (!listed.has(id)) last.delete(id);
    const byHost = new Map<string, ScreenWatchSession[]>();
    for (const s of sessions) {
      const group = byHost.get(s.host);
      if (group) group.push(s); else byHost.set(s.host, [s]);
    }
    for (const [host, group] of byHost) {
      if (busyHosts.has(host)) continue;
      busyHosts.add(host);
      void runBox(group).catch(() => undefined).finally(() => busyHosts.delete(host));
    }
  };

  const timer = setInterval(() => { try { tick(); } catch { /* never out of the timer */ } }, intervalMs);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
