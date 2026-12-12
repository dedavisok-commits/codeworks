// First, before any other module loads: the sockets systemd passed are taken, and their variables cleared before any
// child process could inherit them.
import { appListenOptions, previewListenFd, systemdSockets } from './lib/systemdSockets.js';
import { DEFAULT_PORT, defaultSettingsPath, upgradeIfOld } from './services/hookInstaller.js';
import { warmClaudeVersion } from './services/claudeVersion.js';
import { guardStatus, installGuard } from './services/sessionGuard.js';
import { killLiveGroups } from './services/mods/index.js';
import { HOOK_TOKEN, HOST, ownsItsData, PORT, STATE_DIR, TMUX_SOCKET } from './config.js';
import { browsers } from './services/browser.js';
import { wheel } from './services/wheel.js';
import { restoreAccountLimits, startAccountLimitsPoller } from './services/accountLimits.js';
import { openDb, EventStore, KV } from './lib/db.js';
import { Auth } from './lib/auth.js';
import { Bus } from './lib/bus.js';
import { Tmux } from './services/tmux.js';
import { TmuxHealer } from './services/tmuxHeal.js';
import { closeControlClients } from './services/termBridge.js';
import { SettingsStore } from './services/settings.js';
import { Sessions } from './services/sessions.js';
import { startAgentsPoller } from './services/agents.js';
import { buildApp, type RoutePlugin } from './app.js';
import { attachWebSockets } from './ws.js';
import type { Ctx } from './ctx.js';
import { routesForEdition, startServices } from './plugins.js';
import { todoTracker } from './services/todo.js';
import { lastUsed } from './services/lastUsed.js';
import { helperCloser } from './services/helperEnd.js';
import { connections } from './services/remote/connections.js';
import { isPrepared, preparedClaudeVersion, startBoxes } from './services/remote/manager.js';
import { startLogCopy } from './services/remote/logs.js';
import { boxTmuxes } from './services/remote/tmux.js';
import { boxLists } from './services/remote/boxLists.js';
import { startScreenWatch } from './services/remote/screenWatch.js';
import { screenWatchFor } from './services/remote/screenWiring.js';
import { syncOwnerFile } from './lib/owner.js';
import { claudeLogin } from './services/claudeLogin.js';
import { buildLaunch } from './features/launch.js';
import { featureOn, loadFeaturesSafely, stopFeatures } from './features/loader.js';
import { retention } from './lib/retention.js';

const db = openDb();
const kv = new KV(db);
const bus = new Bus();
const events = new EventStore(db);
const settings = new SettingsStore(kv);
// A tmux stuck shutting down (a leftover terminal connection holding it) is repaired by CodeWorks itself (services/tmuxHeal.ts):
// a refused command waits, looks again and repairs; every minute leftovers are ended; the Fix tmux button runs it too.
const tmuxHealer = new TmuxHealer({ socket: TMUX_SOCKET });
const tmux = new Tmux(undefined, undefined, undefined, { healer: tmuxHealer });
// CodeWorks' tmux server refuses kill-server (services/tmuxServerLock.ts); with no server yet, the first session sets it.
void tmux.lockKillServer();
const auth = new Auth(db);
await auth.ensurePassword();
// The sign-in rule: every device signs in with the password once, so the logins made
// before it (some by the old no-password stamp, old e2e ones whose cookies sat in readable traces) end here, once.
auth.revokeAllOnce(kv, 'signin-2026-10-12');
// Private files (DB, credentials, token) are created above under umask 077; project files (boards, uploads) get normal modes.
process.umask(0o022);
syncOwnerFile(); // the bridge mod words its messages with the owner's name (lib/owner.ts)
const health: Ctx['health'] = { startedAt: Date.now(), hookEvents: 0, lastHookAt: 0, wsClients: 0, termClients: 0, lastError: null };
// Sessions on other boxes: with no boxes in Settings, none of this reaches anything.
// A box is taken off the list when Settings no longer has it, not when its connection couldn't be made (that box is down).
// A start on a box (step 8) runs its folder checks through that box's held connection, and only on a prepared box.
// Each box's own tmux (a RemoteTmux over its held connection): Sessions' and the screen watch's way to reach a box.
// The box list as the switch has it (features/remote-boxes, Settings › Features): none while Other boxes is off, so nothing
// connects, copies logs or watches screens then. Settings keeps the saved list for when it is on again.
// Sessions' "taken off the list" test reads Settings' own list, never the switch's: a box session is ended only when its
// box was taken off the list, not while the switch is off (Sessions skips the boxes then, enabled below).
const { active: activeBoxes, listed: listedBoxes } = boxLists(() => settings.get().boxes, () => featureOn('remote-boxes'));
const boxTmux = boxTmuxes(connections, listedBoxes);
const sessions = new Sessions(events, kv, bus, tmux, settings, undefined, {
  boxes: boxTmux,
  health,
  ssh: (id) => connections.get(id),
  prepared: (box) => isPrepared(box),
  enabled: () => featureOn('remote-boxes'),
});
// A coordinator session on a box needs a new enough Claude Code there: what the last Prepare box found.
sessions.boxClaudeVersion = (box) => preparedClaudeVersion(box);

// Settled right after app.listen below, when the data is this CodeWorks's own: a feature's start work that acts on the
// data's jobs waits for it (ctx.ts ownsData).
let markOwnsData: () => void = () => undefined;
const ctx: Ctx = {
  db, events, kv, bus, auth, tmux, tmuxHealer, sessions, settings, health,
  boxes: connections,
  snapshot: {},
  ownsData: new Promise<void>((resolve) => { markOwnsData = resolve; }),
};
// The boxes' held SSH connections follow Settings' box list, now and after every save of it. One-way: CodeWorks only
// reaches into a box; nothing here listens for one.
// While Other boxes is switched off (the clean edition's start) the list it reads is empty, so it holds no connection.
const boxManager: { sync(): Promise<void>; close(): Promise<void> } = startBoxes({
  connections,
  boxes: activeBoxes,
  health,
  // The box sessions' Claude logs, copied to STATE_DIR/remote (where transcripts.ts and tokenUsage.ts read them).
  // The box list names each box session's events after the box's project folders ('<box id>:<name>').
  // With them, the first time the list has a box, the watch of the box sessions' screens: a permission or other question
  // open on a box raises needs-you (Sessions.applyScreenPrompt), as a hook does for a session here; it reads each screen
  // through the session's own box's tmux (boxTmux), never this server's. Both stop with the manager (shutdown).
  startLogCopy: () => {
    const stopCopy = startLogCopy({ sessions, boxes: activeBoxes, connections, stateDir: STATE_DIR });
    let stopWatch = () => {};
    try { stopWatch = startScreenWatch(screenWatchFor(sessions, boxTmux)); } catch (e) {
      health.lastError = { message: `Other boxes: the screen watch couldn't start: ${(e as Error).message}`.slice(0, 300), at: Date.now() };
    }
    return () => { stopWatch(); stopCopy(); };
  },
});
ctx.syncBoxes = () => boxManager.sync();

// Every feature's folder is found, migrated and probed here; its routes join the app below (features/loader.ts).
const features = await loadFeaturesSafely(ctx);
// After the features are loaded, so the box list follows Other boxes' switch (featureOn is false before).
await boxManager.sync().catch((e) => { health.lastError = { message: `Other boxes: ${(e as Error).message}`.slice(0, 300), at: Date.now() }; });
ctx.sessions.launchParts = (input) => buildLaunch(ctx, input);
const app = await buildApp(ctx, [...routesForEdition(), features.routes] as RoutePlugin[]);
attachWebSockets(app, ctx);
await sessions.reconcile();
setInterval(() => void sessions.reconcile().catch(() => undefined), 10_000);
startAgentsPoller(ctx);
await startServices(ctx);
restoreAccountLimits(ctx); // each account's last usage-limits reading, and usage credits counted from it (services/accountLimits.ts)
startAccountLimitsPoller(ctx); // an account no session has reported for lately: its own /usage report fills the meters in
// The activity record's keeping time is the person's (Settings › Features › Data and retention, lib/retention.ts; 30 days unless changed).
events.prune(retention().eventsDays);
setInterval(() => events.prune(retention().eventsDays), 6 * 3600_000).unref();

// A CodeWorks killed hard may have left the wheel's x11vnc and plain Chrome running (verified exactly, then killed) and its folders.
try { wheel.reapLeftovers(); } catch { /* never block the start */ }

// Under systemd the port is systemd's (deploy/systemd/codeworks-app.socket) and keeps listening while CodeWorks restarts:
// listen on the socket it passed. Started any other way (tests, e2e, a copy by hand), bind HOST:PORT as before.
await app.listen(appListenOptions(systemdSockets, HOST, PORT));
// Holding the port isn't owning the data: a copy by hand on the live data with another port never acts on its jobs.
if (ownsItsData(process.env.CODEWORKS_DATA_DIR, PORT, DEFAULT_PORT)) markOwnsData();
// Leftover terminal connections of an earlier CodeWorks (their parent gone) are ended now and every minute, before they can
// hold tmux up (services/tmuxHeal.ts). Only once this CodeWorks holds its port: a second start that can't bind it never
// ticks. A refused tmux command before this (the first reconcile) still gets the repair through Tmux.
const stopTmuxHealer = tmuxHealer.start();
// Session keys: CodeWorks' hooks and session guard of the kind before them send only the shared
// key, which a pane with its own key may no longer use, so the CodeWorks the hooks report to brings its own entries up to
// date. Only once it holds that port (a second start that can't bind it never gets here) and only on the real data
// folder: a copy with a data folder of its own never writes Claude Code's settings (a test copy that did once had every
// hook refused for an hour, config.ts).
if (!process.env.CODEWORKS_DATA_DIR && PORT === DEFAULT_PORT) {
  const lastError = (e: unknown) => { health.lastError = { message: `Couldn't bring CodeWorks' hooks up to date: ${(e as Error).message}`.slice(0, 300), at: Date.now() }; };
  try {
    const g = guardStatus(defaultSettingsPath());
    if (g.installed && !g.current) installGuard(defaultSettingsPath());
  } catch (e) { lastError(e); }
  // The hooks wait for `claude --version` (which events this Claude Code knows), asked without holding the server up; it
  // answers null at worst, and then no optional event is added or taken out.
  void warmClaudeVersion().then((version) => { try { upgradeIfOld(defaultSettingsPath(), HOOK_TOKEN, version); } catch (e) { lastError(e); } });
}
let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  // First of all, and without waiting: a test run of a mod (a process group of its own) must not outlive this process.
  killLiveGroups();
  // A restart never waits for systemd's kill (TimeoutStopSec=15). With the wheel taken, the plain Chrome gets its SIGTERM time to
  // save the cookies of the check (wheel.shutdown takes at most about 10 s), so the limit is longer then.
  setTimeout(() => process.exit(0), wheel.active() ? 11_000 : 5000).unref();
  await wheel.shutdown().catch(() => undefined); // before the browser: the wheel hands the profile back, nothing is left running
  await browsers.close().catch(() => undefined);
  // A Sign in to Claude left waiting (clean edition) is ended, never left behind.
  try { claudeLogin().stop(); } catch { /* never block the exit */ }
  // Closing only closes this process's copy of a socket systemd passed: systemd's stays listening, so requests that come
  // in now wait in its queue for the next process instead of being refused. So a preview proxy on systemd's socket stops
  // listening at once; nothing waits for its open tunnels (a dev server's live reload), which end with the process. One
  // on a port it bound itself keeps it until the process exits, as before: closing that early would only free the port
  // for longer.
  if (previewListenFd(systemdSockets) !== undefined) void ctx.closePreview?.().catch(() => undefined);
  await app.close().catch(() => undefined);
  // This CodeWorks' own terminal connections detach and end with it: one left running can keep tmux from ever finishing
  // its exit, and then no session starts (services/tmuxHeal.ts).
  stopTmuxHealer();
  await closeControlClients(1500).catch(() => undefined);
  // The log copy stops; the boxes' held SSH connections stay up for the next CodeWorks (ssh.ts).
  await boxManager.close().catch(() => undefined);
  // The To-do & plan working-time clock is saved every 30 s: keep the last changes too (a Stop lost here would count as
  // up to 30 minutes of work after the restart).
  try { todoTracker(ctx).flush(); } catch { /* never block the exit */ }
  // Continue last: a memory write held back (at most one per session per 10 s) goes out now.
  try { lastUsed(ctx).close(); } catch { /* never block the exit */ }
  helperCloser(ctx).close();
  await stopFeatures().catch(() => undefined); // each feature's service stops
  db.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
