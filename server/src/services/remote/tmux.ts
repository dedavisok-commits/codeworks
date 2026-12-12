import { TMUX_SOCKET } from '../../config.js';
import { Tmux, underTest, type TmuxSession } from '../tmux.js';
import type { Connections } from './connections.js';
import { RemoteCommandError, type SshBox } from './ssh.js';

/**
 * tmux on a box (build contracts, step 3). Everything Tmux does stays as it is; only the one
 * place that runs tmux changes: here it runs `tmux -L codeworks ...` on the box through the box's held SSH connection.
 * SshBox.run quotes every argument for the box's shell, and free text (paste()'s buffer) goes on stdin, as on this box.
 */
export class RemoteTmux extends Tmux {
  constructor(readonly ssh: Pick<SshBox, 'run'>, private socket = TMUX_SOCKET) {
    super('tmux');
  }

  /**
   * The one place tmux runs on a box. Under the test runner it goes through the same safety layer as this box's tmux
   * (underTest in ../tmux.ts): the live socket is refused, and a session start that names claude gets the stand-in or is
   * refused. The PATH stand-in and scripts/test-session-guard.sh only see this box, so without this a test that reached a
   * real box would start a real Claude Code there. Outside a test run the arguments go as they are.
   */
  override async tmux(args: string[], input?: string): Promise<string> {
    return await this.ssh.run(['tmux', '-L', this.socket, ...underTest(this.socket, args)], input === undefined ? {} : { input });
  }

  /**
   * A box's tmux server is left as it was: the kill-server lock (tmuxServerLock.ts) is set only on the tmux server of
   * the computer CodeWorks runs on, so a session start on a box costs no extra SSH round trip and changes nothing there
   * it didn't before.
   */
  override async lockKillServer(): Promise<boolean> {
    return false;
  }

  /**
   * remain-on-exit is set in the same tmux call as new-session: over SSH the separate set-option comes a round trip later,
   * and a Claude that exits at once (a bad flag, a missing folder) would take its tmux session with it, leaving nothing
   * for reconcile to read its last words from.
   */
  protected override alongWithNewSession(name: string): string[] {
    return [';', 'set-option', '-t', name, 'remain-on-exit', 'on'];
  }

  /**
   * As Tmux.list. With timeoutMs the box gets that long to answer (instead of SshBox.run's default 15 s), and one that
   * doesn't throws HostUnreachable: naming a session on this server asks every box with a short limit (Sessions.nextName).
   */
  override async list(opts: ListOptions = {}): Promise<TmuxSession[]> {
    if (opts.timeoutMs === undefined) return await super.list();
    const ssh = this.ssh;
    const timeoutMs = opts.timeoutMs;
    // A copy whose every command carries the limit: nothing shared changes, so lists running at once don't mix limits.
    return await new RemoteTmux({ run: (argv, o = {}) => ssh.run(argv, { ...o, timeoutMs }) }, this.socket).list();
  }

  /**
   * Only tmux's own "no server" answer (exit code 1, as on this box) means the box has no sessions. A box that can't be
   * reached (HostUnreachable) or any other failure is thrown on, so reconcile never takes a network blip, or a tmux it
   * isn't allowed to ask, for every session on the box having ended.
   */
  protected override listFailureIsEmpty(err: unknown): boolean {
    return err instanceof RemoteCommandError && err.exitCode === 1 && NO_SERVER.test(err.stderr);
  }
}

/**
 * What tmux says when no server is running on that socket, as on this box (localNoServer in ../tmux.ts): "no server running
 * on <socket>", or "error connecting to <socket> (No such file or directory)". "error connecting to ... (Permission
 * denied)" and the like mean the box's tmux couldn't be asked, not that nothing runs there.
 */
const NO_SERVER = /no server running on |error connecting to .*\(No such file or directory\)/;

export interface ListOptions {
  /** How long the box gets to answer; SshBox.run's own default when left out. */
  timeoutMs?: number;
}

/** A box's tmux: Tmux, whose list can be given a time limit. */
export type BoxTmux = Tmux & { list(opts?: ListOptions): Promise<TmuxSession[]> };

/**
 * What Sessions needs to reach the boxes' tmux: the ids of the boxes with a connection, each box's RemoteTmux
 * (undefined: no connection for it), and the ids on Settings' box list. A box on the list whose connection couldn't be
 * made is still listed (it is down, not taken off); only a box that is not on the list at all was taken off.
 */
export interface BoxTmuxes {
  ids(): string[];
  tmux(id: string): BoxTmux | undefined;
  /** Settings' box list (ids). Left out: the boxes with a connection (ids()). */
  listed?(): string[];
}

/**
 * The boxes' tmux, from the Connections registry. One RemoteTmux per SshBox: a box whose address or user changed gets a
 * fresh SshBox there, and so a fresh RemoteTmux here, never one still talking to the old address.
 */
export function boxTmuxes(connections: Pick<Connections, 'ids' | 'get'>, listed?: () => string[]): BoxTmuxes {
  const made = new WeakMap<SshBox, RemoteTmux>();
  return {
    ids: () => connections.ids(),
    ...(listed ? { listed } : {}),
    tmux: (id) => {
      const box = connections.get(id);
      if (!box) return undefined;
      let t = made.get(box);
      if (!t) { t = new RemoteTmux(box); made.set(box, t); }
      return t;
    },
  };
}
