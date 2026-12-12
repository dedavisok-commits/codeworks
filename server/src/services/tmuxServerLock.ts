/**
 * CodeWorks' own tmux server refuses the command 'kill-server' (the second layer under the session guard,
 * guard/session-guard.mjs). A Claude helper's unquoted here-document once ran a backticked 'tmux kill-server' that the
 * guard's text check missed, and every CodeWorks session in every project ended at once. A text check can always
 * miss a new spelling, so the server itself is told to treat kill-server as something else.
 *
 * How: tmux looks up a command's name in the server option command-alias before its own commands, matching the whole
 * name exactly (cmd_get_alias). So an alias named 'kill-server', and one for each shorter name tmux would still take
 * for it ('kill-ser', 'kill-serv', 'kill-serve'; 'kill-se' is also kill-session, so tmux refuses it anyway), turns the
 * command into a message and a failing has-session, so the tmux client exits with 1. Tried on throwaway tmux 3.6 servers
 * (-S /tmp/cwg-<pid>-<n>.sock, never CodeWorks' own): it stops 'tmux kill-server' and its short names from the command
 * line, inside a ';' chain, from source-file, if-shell, run-shell -C, and from a tmux client that run-shell starts.
 *
 * What it does not cover:
 *   - an alias someone adds whose text is kill-server ('set -s command-alias[5] q=kill-server', then 'tmux q'): tmux
 *     reads an alias's text with aliases switched off (CMD_PARSE_NOALIAS), so that runs the real kill-server. Tried on a
 *     throwaway server: it ends it. The session guard is what stops this: it refuses any command-alias change on
 *     CodeWorks' server, under any short name of the option ('command-a'), and an alias whose text is or may be
 *     kill-server on any server;
 *   - a session (or anyone) that unsets the lock's entries first ('set -su command-alias[903]', or the whole list): the
 *     guard refuses that on CodeWorks' server too, and CodeWorks sets them again at the next session start or restart;
 *   - killing the tmux server's process itself, the settings that end the server or its sessions (exit-unattached,
 *     destroy-unattached), and moving another session's last window or pane away: the session guard's job;
 *   - a tmux server other than CodeWorks' own on this box. Servers on other boxes are left as they were (RemoteTmux
 *     doesn't set it).
 * CodeWorks never needs kill-server: it ends sessions one by one (Tmux.kill, Tmux.killId).
 *
 * What the two layers stop, and what they can't: both are built against accidents (like that one), not against a
 * session set on ending the server. This lock stops the command kill-server in every spelling tmux accepts for it on
 * CodeWorks' server; the session guard stops the commands, settings and kills its tests list (server/test/
 * sessionGuard*.test.ts), and refuses what it can't read on CodeWorks' server. The guard reads command text, so it can't
 * catch every spelling written on purpose, or a program it doesn't know that ends sessions its own way.
 */

/** Where in command-alias CodeWorks keeps its entries: far above tmux's own (0 to 5) and the usual ones in a tmux.conf. */
export const LOCK_ALIAS_START = 900;

/** Every name tmux reads as kill-server: the full name and each shorter start of it that only kill-server has. */
export const KILL_SERVER_NAMES = ['kill-server', 'kill-serve', 'kill-serv', 'kill-ser'] as const;

/** The session has-session looks for (and never finds), so the client exits with 1 and says why on standard error. */
export const LOCK_SESSION = 'kill-server-is-switched-off-by-CodeWorks';

/** What a client that sends kill-server is told on standard output (no '#' or ';', which tmux would read itself). */
export const LOCK_MESSAGE = "CodeWorks: tmux kill-server is switched off on CodeWorks' tmux server, because it would end every CodeWorks session at once. End one session with kill-session -t <name> instead.";

/** What each alias runs instead. */
export const LOCK_COMMAND = `display-message -p "${LOCK_MESSAGE}" ; has-session -t "=${LOCK_SESSION}"`;

/**
 * The tmux arguments (after '-L <socket>') that set the aliases, as one tmux call: set-option commands joined by ';'.
 * Setting them again is harmless (each index is simply overwritten).
 */
export function killServerLockArgs(): string[] {
  const out: string[] = [];
  KILL_SERVER_NAMES.forEach((name, i) => {
    if (out.length) out.push(';');
    out.push('set-option', '-s', `command-alias[${LOCK_ALIAS_START + i}]`, `${name}=${LOCK_COMMAND}`);
  });
  return out;
}

/**
 * Set the aliases on the server `tmux` talks to. Never throws: with no server running yet tmux answers "no server running"
 * (set-option doesn't start one), and the next session start sets them; a tmux too old for command-alias just refuses.
 * Returns whether tmux took them.
 */
export async function lockKillServer(tmux: (args: string[]) => Promise<string>): Promise<boolean> {
  try { await tmux(killServerLockArgs()); return true; } catch { return false; }
}
