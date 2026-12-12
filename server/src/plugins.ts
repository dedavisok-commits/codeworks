// Registration point for route plugins and background services added per milestone.
// Each builder appends its import here; keeping this list in one small file keeps merges trivial.
import type { RoutePlugin } from './app.js';
import type { Ctx } from './ctx.js';
import projectRoutes from './routes/projects.js';
import historyRoutes from './routes/history.js';
import lastUsedRoutes from './routes/lastUsed.js';
import hiddenRoutes from './routes/hidden.js';
import hooksAdminRoutes from './routes/hooksAdmin.js';
import fileRoutes from './routes/files.js';
import previewRoutes from './routes/preview.js';
import commandRoutes from './routes/commands.js';
import systemRoutes from './routes/system.js';
import boardRoutes from './routes/boards.js';
import diagramRoutes from './routes/diagrams.js';
import modRoutes from './routes/mod.js';
import askClaudeRoutes from './routes/askClaude.js';
import v2Routes from './routes/v2.js';
import boardAiRoutes from './routes/boardAi.js';
import boardAssetsRoutes from './routes/boardAssets.js';
import controlClaudeRoutes from './routes/controlClaude.js';
import controlOpenclawRoutes from './routes/controlOpenclaw.js';
import controlBoxRoutes from './routes/controlBox.js';
import boardCaptureRoutes from './routes/boardCapture.js';
import noteRoutes from './routes/notes.js';
import speechRoutes from './routes/speech.js';
import promptRewriteRoutes from './routes/promptRewrite.js';
import clipboardRoutes from './routes/clipboard.js';
import errorRoutes from './routes/errors.js';
import modErrorRoutes from './routes/modErrors.js';
import styleGuideRoutes from './routes/styleGuide.js';
import interviewRoutes from './routes/interview.js';
import newProjectRoutes from './routes/newProject.js';
import androidAppsRoutes from './routes/androidApps.js';
import androidEmulatorRoutes from './routes/androidEmulator.js';
import androidRoutes from './routes/android.js';
import folderRoutes from './routes/folders.js';
import handoffRoutes from './routes/handoffs.js';
import todoRoutes from './routes/todo.js';
import ideaRoutes from './routes/ideas.js';
import planRoutes from './routes/plan.js';
import boxRoutes from './routes/boxes.js';
import boxProjectRoutes from './routes/boxProjects.js';
import hearingRoutes from './routes/hearing.js';
import stuckRoutes from './routes/stuck.js';
import catchUpRoutes from './routes/catchUp.js';
import waitingRoutes from './routes/waiting.js';
import waitingOnYouRoutes from './routes/waitingOnYou.js';
import consoleRoutes from './routes/console.js';
import upNextRoutes from './routes/upNext.js';
import compareRoutes from './routes/compare.js';
import pictureRoutes from './routes/pictures.js';
import pageMarkupRoutes from './routes/pageMarkup.js';
import restoreRoutes from './routes/restore.js';
import tempSpaceRoutes from './routes/tempSpace.js';
import heartbeatRoutes from './routes/heartbeat.js';
import modsRoutes from './routes/mods.js';
import artifactRoutes from './routes/artifacts.js';
import noticeRoutes from './routes/notices.js';
import codeRoutes from './routes/code.js';
import editorRoutes from './routes/editor.js';
import featureRoutes from './routes/features.js';
import { featureOn, OFF_HEADER, startFeatureServices } from './features/loader.js';
import { startProjectScanner } from './services/projects.js';
import { historyIndex, startTranscriptTailer } from './services/transcripts.js';
import { startProjectWatchers } from './services/watchers.js';
import { startPreviewProxy } from './services/previewProxy.js';
import { startBoardWatcher } from './services/boardWatcher.js';
import { startDiagramWatcher } from './services/diagramWatcher.js';
import { contextGauge } from './services/contextGauge.js';
import { errorInbox, startErrorInbox } from './services/errorInbox.js';
import { todoTracker } from './services/todo.js';
import { hearing } from './services/hearing.js';
import { stuck } from './services/stuck.js';
import { upNext } from './services/upNext.js';
import { restorePoints } from './services/restorePoints.js';
import { lastUsed } from './services/lastUsed.js';
import { helperCloser } from './services/helperEnd.js';
import { tempSpace } from './services/tempSpace.js';
import { previewListenFd, systemdSockets } from './lib/systemdSockets.js';
import { isClean } from './profile/index.js';

const allRoutes: RoutePlugin[] = [
  boardAiRoutes,
  boardAssetsRoutes,
  controlClaudeRoutes,
  controlOpenclawRoutes,
  controlBoxRoutes,
  boardCaptureRoutes,
  noteRoutes,
  speechRoutes,
  promptRewriteRoutes,
  clipboardRoutes,
  errorRoutes,
  modErrorRoutes,
  styleGuideRoutes,
  interviewRoutes,
  newProjectRoutes,
  androidAppsRoutes,
  androidEmulatorRoutes,
  androidRoutes,
  folderRoutes,
  handoffRoutes,
  todoRoutes,
  ideaRoutes,
  planRoutes,
  boxRoutes,
  boxProjectRoutes,
  hearingRoutes,
  stuckRoutes,
  catchUpRoutes,
  waitingRoutes,
  waitingOnYouRoutes,
  consoleRoutes,
  upNextRoutes,
  compareRoutes,
  pictureRoutes,
  pageMarkupRoutes,
  restoreRoutes,
  tempSpaceRoutes,
  heartbeatRoutes,
  modsRoutes,
  artifactRoutes,
  noticeRoutes,
  codeRoutes,
  editorRoutes,
  featureRoutes,
  projectRoutes,
  historyRoutes,
  lastUsedRoutes,
  hiddenRoutes,
  hooksAdminRoutes,
  fileRoutes,
  previewRoutes,
  commandRoutes,
  systemRoutes,
  boardRoutes,
  diagramRoutes,
  modRoutes,
  askClaudeRoutes,
  v2Routes,
];

/** Routes that only make sense on the home edition's server: the clean edition leaves them out (the Control page's box column). */
const homeOnlyRoutes: ReadonlySet<RoutePlugin> = new Set<RoutePlugin>([controlBoxRoutes]);

/**
 * Routes of the program's own parts that have a switch (in both editions, off by default in the
 * clean one): each answers the feature-off 404 while its feature (server/src/features/<id>/) is off, before its handler runs.
 */
const switchedRoutes: ReadonlyMap<RoutePlugin, string> = new Map<RoutePlugin, string>([
  [controlOpenclawRoutes, 'openclaw'],
  [androidAppsRoutes, 'android-tools'],
  [androidEmulatorRoutes, 'android-tools'],
  [androidRoutes, 'android-tools'],
  [boxRoutes, 'remote-boxes'],
  [boxProjectRoutes, 'remote-boxes'],
]);

/** A route plugin in a scope of its own whose every route answers the feature-off 404 while the feature is off. */
export function behindSwitch(feature: string, plugin: RoutePlugin): RoutePlugin {
  return async (app, ctx) => {
    await app.register(async (scope) => {
      scope.addHook('onRequest', async (_req, reply) => {
        if (!featureOn(feature)) return reply.code(404).header(OFF_HEADER, feature).send({ error: 'Not found', featureOff: feature });
      });
      await plugin(scope, ctx);
    });
  };
}

/** The route plugins of the current edition, worked out when asked (so a test can run as either edition). */
export function routesForEdition(): RoutePlugin[] {
  return allRoutes
    .filter((r) => !(isClean() && homeOnlyRoutes.has(r)))
    .map((r) => (switchedRoutes.has(r) ? behindSwitch(switchedRoutes.get(r)!, r) : r));
}

/** The routes of the edition this process started as. */
export const extraRoutes: RoutePlugin[] = routesForEdition();

export async function startServices(ctx: Ctx): Promise<void> {
  todoTracker(ctx); // first: the To-do & plan window's working time counts from every hook event
  const scanner = startProjectScanner(ctx);
  ctx.refreshProjects = scanner.refresh;
  contextGauge(ctx).seed(); // before the tailer, so restored readings are there for the first hello
  startTranscriptTailer(ctx);
  void historyIndex(ctx).refresh(0).catch(() => undefined); // warm the history index
  startProjectWatchers(ctx);
  startBoardWatcher(ctx);
  startDiagramWatcher(ctx);
  startErrorInbox(ctx);
  // The test phone and Android tools: the android-tools feature's service (features/android-tools), while it is on.
  hearing(ctx).start(); // "Can CodeWorks hear Claude?": reads Claude Code's settings and the hooks' key file every minute, never writes
  stuck(ctx).start(); // "May be stuck": looks at every working session every 30 s; only reads, never acts on one
  lastUsed(ctx).start(); // Continue last: remembers the session the owner last typed in (overall and per project)
  upNext(ctx).start(); // Up next: every 5 s, sends a session's next lined-up job once the session is free
  helperCloser(ctx).start(); // Helper sessions: every 30 s, closes a session Claude opened once it has finished and sat idle
  tempSpace(ctx).start(); // Temp space: how full /tmp is against the owner's limit (every minute) and who holds it (a walk every 10 min); only reads
  restorePoints(ctx).start(); // Restore points: a point when a checklist step is ticked, and the 48-hour prune every hour
  await startFeatureServices(ctx); // the services of the features that are on, and the hourly prune of their stores (features/loader.ts)
  // The error inbox's first prune, after the retention feature has handed in its period (lib/retention.ts), never before.
  try { errorInbox(ctx).prune(); } catch (e) { console.error('error inbox prune failed:', (e as Error).message); }
  // Under systemd the preview port is its socket too (deploy/systemd/codeworks-preview.socket); otherwise undefined.
  const preview = await startPreviewProxy(ctx, { fd: previewListenFd(systemdSockets) }).catch((e) => console.error('preview proxy failed to start:', (e as Error).message));
  if (preview) ctx.closePreview = preview.close;
}
