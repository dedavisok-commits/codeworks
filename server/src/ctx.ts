import type { Auth } from './lib/auth.js';
import type { Bus } from './lib/bus.js';
import type { DB, EventStore, KV } from './lib/db.js';
import type { Sessions } from './services/sessions.js';
import type { SettingsStore } from './services/settings.js';
import type { Tmux } from './services/tmux.js';
import type { TmuxHealer } from './services/tmuxHeal.js';
import type { Connections } from './services/remote/connections.js';
import type { TermSizes } from './services/termBridge.js';

export interface Health {
  startedAt: number;
  hookEvents: number;
  lastHookAt: number;
  wsClients: number;
  termClients: number;
  lastError: { message: string; at: number } | null;
}

/** Shared dependencies handed to every route plugin and service. */
export interface Ctx {
  db: DB;
  events: EventStore;
  kv: KV;
  bus: Bus;
  auth: Auth;
  tmux: Tmux;
  /** Repairs CodeWorks' tmux when it is stuck shutting down (services/tmuxHeal.ts; the Fix tmux button). Set by index.ts only. */
  tmuxHealer?: TmuxHealer;
  sessions: Sessions;
  settings: SettingsStore;
  health: Health;
  /** Extra state services may publish for the hello message (agents, projects...). */
  snapshot: Record<string, unknown>;
  /** Set by the project scanner: rescan projects now (used by file watchers). */
  refreshProjects?: () => Promise<void>;
  /** Set by startServices: stop the preview proxy (index.ts shutdown on systemd's socket, so its requests too wait for the
   *  next process). */
  closePreview?: () => Promise<void>;
  /** Other boxes on the LAN: each listed box's held SSH connection (remote/connections.ts). Set by index.ts. */
  boxes?: Connections;
  /** Set by index.ts (remote/manager.ts): match the connections to Settings' box list again, after it changed. */
  syncBoxes?: () => Promise<void>;
  /** Who sets each tmux session's size (services/termBridge.ts). Set by attachWebSockets; the question card's driver holds a session big enough while it works. */
  termSizes?: TermSizes;
  /**
   * Set by index.ts: settles once this CodeWorks holds its port (after app.listen) and the data is its own (config.ts
   * ownsItsData: the real service on its own port, or a copy with its own data folder). Start work that acts on the data's
   * jobs waits for it, so a second start that can't bind the port, or a copy by hand on the live data with another port,
   * never does it. Never settles where it isn't set (tests) or the data isn't its own.
   */
  ownsData?: Promise<void>;
  /** Override of ~/.claude/projects (tests). */
  transcriptsDir?: string;
  /** Override of STATE_DIR/remote, where the copies of the boxes' session logs are (remote/logs.ts; tests). */
  remoteLogsDir?: string;
}
