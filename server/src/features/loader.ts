import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { RoutePlugin } from '../app.js';
import type { Ctx } from '../ctx.js';
import { isClean } from '../profile/index.js';
import { guardIngest, ingestAllowed } from '../routes/hooks.js';
import { callerRefusal, type CallerRefusal } from '../services/bridgeCaller.js';
import { hearing } from '../services/hearing.js';
import { discoverFeatures, type FoundFeature } from './discover.js';
import { routeProblem } from './rules.js';
import { loaderTimeouts, within } from './timeout.js';
import { EDU_DEFAULT, type FeatureGroup, type FeatureHandle, type FeatureStore, type ServerFeature } from './types.js';

/**
 * The feature loader: finds the
 * features (discover.ts), runs each one's migrate, probes its routes, registers them in their own scope (404 while the
 * feature is off, the hook-key check on its /api/mod/ routes), starts and stops its service as its switch changes,
 * and prunes the stores every hour. Each step is caught per feature: one failure never stops CodeWorks or another feature.
 *
 * One loader per process, so featureOn(id) and the others need no ctx: loadFeatures(ctx) sets it up, and
 * startFeatureServices(ctx) (called from plugins.ts startServices) starts the services of the features that are on.
 */

/** What GET /api/features says about one feature (the same shape as web/src/features/types.ts FeatureInfo). */
export interface FeatureInfo {
  id: string;
  title: string;
  description: string;
  group: FeatureGroup;
  edition: 'both' | 'home';
  on: boolean;
  /** Has a switch of its own: false for group 'none' and for Education (its one switch is the group's). */
  switchable: boolean;
  /** Why the loader refused it (it is then off and can't be switched), if it did. */
  problem?: string;
  /** On, but its background work didn't start: why. It stays on, so its buttons show, and turning it off and on tries again. */
  notRunning?: string;
  /** The feature it is part of (types.ts needs): off whenever that one is. */
  needs?: string;
}

/** The saved switch state, in kv under `features`: only values that differ from the starting state. */
interface FeatureState { on: Record<string, boolean>; groups: { edu?: boolean } }

interface Probed { method: string; url: string }
interface Entry {
  id: string;
  feature: ServerFeature;
  dir: FoundFeature['dir'];
  handle: FeatureHandle;
  /** Set when the loader refused the feature: it is then never on. */
  refused?: string;
  routes: Probed[];
  /** Fixed /api/mod/<id>/<verb> addresses it declares: a refused feature still answers them with the marked 404. */
  modUrls: string[];
  stop?: () => void | Promise<void>;
  /** Why its service didn't start the last time it was tried (cleared when it starts, or is stopped). */
  serviceError?: string;
}

export { loaderTimeouts };
const STATE_KEY = 'features';
const settingsKey = (id: string) => `feature:${id}:settings`;
/** The most one feature's settings may take, as JSON (PUT /api/features/:id/settings answers 413 above it). */
export const FEATURE_SETTINGS_MAX = 64 * 1024;
const PRUNE_EVERY_MS = 3600_000;
/** The first prune after a start: soon, so a CodeWorks restarted more often than hourly still prunes. */
const PRUNE_FIRST_MS = 60_000;
/** The off marker: the bridge treats only this 404 as "the feature is off". */
export const OFF_HEADER = 'x-codeworks-feature-off';

const S: {
  ctx: Ctx | null;
  entries: Entry[];
  state: FeatureState;
  problems: string[];
  listeners: Set<(id: string, on: boolean) => void>;
  pruneTimer: NodeJS.Timeout | null;
  pruneFirst: NodeJS.Timeout | null;
  queue: Promise<unknown>;
} = { ctx: null, entries: [], state: { on: {}, groups: {} }, problems: [], listeners: new Set(), pruneTimer: null, pruneFirst: null, queue: Promise.resolve() };

const say = (msg: string) => { console.error(`CodeWorks feature: ${msg}`); };
const edKey = (): 'home' | 'clean' => (isClean() ? 'clean' : 'home');
const entryOf = (id: string) => S.entries.find((e) => e.id === id);

/** The marked 404 a feature that is off (or refused) answers every one of its routes with. */
function offReply(reply: FastifyReply, id: string): FastifyReply {
  return reply.code(404).header(OFF_HEADER, id).send({ error: 'Not found', featureOff: id });
}

function readState(ctx: Ctx): FeatureState {
  const raw = ctx.kv.get<unknown>(STATE_KEY, null);
  const out: FeatureState = { on: {}, groups: {} };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const r = raw as { on?: unknown; groups?: unknown };
    if (r.on && typeof r.on === 'object' && !Array.isArray(r.on)) for (const [k, v] of Object.entries(r.on)) if (typeof v === 'boolean') out.on[k] = v;
    const g = r.groups as { edu?: unknown } | undefined;
    if (g && typeof g.edu === 'boolean') out.groups.edu = g.edu;
  }
  return out;
}

/** The contract's rule for "on now" (section 1, State); a feature that `needs` another is on only while that one is too. */
function isOnNow(e: Entry): boolean {
  if (!ownOn(e)) return false;
  if (e.feature.needs === undefined) return true;
  const other = entryOf(e.feature.needs);
  // One level only (types.ts needs): the feature needed is read by its own switch, never by what it needs in turn.
  return !!other && other.feature.needs === undefined && ownOn(other);
}

/** On by its own switch (or its group's, or always for group 'none'), whatever it needs. */
function ownOn(e: Entry): boolean {
  if (e.refused) return false;
  const d = e.feature;
  if (d.group === 'none') return true;
  const ed = edKey();
  if (d.group === 'edu') return S.state.groups.edu ?? EDU_DEFAULT[ed];
  return S.state.on[d.id] ?? d.defaultOn?.[ed] ?? false;
}

function makeHandle(id: string, feature: ServerFeature): FeatureHandle {
  return {
    id,
    isOn: () => featureOn(id),
    settings: () => {
      const defaults = feature.settings?.defaults;
      if (!feature.settings || !S.ctx) return defaults;
      const raw = S.ctx.kv.get<unknown>(settingsKey(id), undefined);
      if (raw === undefined) return defaults;
      try { return feature.settings.parse(raw); } catch { return defaults; }
    },
  };
}

/** Runs a feature's `routes` against a throwaway Fastify instance and records each method and URL it declares. */
async function probeRoutes(e: Entry, ctx: Ctx): Promise<Probed[]> {
  const p = Fastify({ logger: false });
  const seen: Probed[] = [];
  p.addHook('onRoute', (o) => { for (const m of ([] as string[]).concat(o.method as string | string[])) seen.push({ method: m, url: o.url }); });
  try {
    await within((async () => { await e.feature.routes!(p, ctx, e.handle); await p.ready(); })(), loaderTimeouts.step, 'its routes set-up');
  } finally { await p.close().catch(() => undefined); }
  // Fastify adds a HEAD route beside every GET: not the feature's own declaration.
  return seen.filter((r) => !(r.method === 'HEAD' && seen.some((o) => o.method === 'GET' && o.url === r.url)));
}

/** The bridge addresses (POST /api/mod/<id>/<verb>, fixed) among what a feature declared. */
const modUrlsOf = (id: string, seen: Probed[]): string[] =>
  [...new Set(seen.filter((r) => r.method === 'POST' && r.url.startsWith(`/api/mod/${id}/`) && routeProblem(id, r.url) === null).map((r) => r.url))];

function refuse(e: Entry, why: string): void {
  e.refused = why;
  const msg = `${e.dir}/${e.id}: ${why}`;
  S.problems.push(msg);
  say(`not loaded: ${msg}`);
}

/** A problem for the list and the log, once: the same words are not added again on a later failed try. */
function noteProblem(msg: string): void {
  if (S.problems.includes(msg)) return;
  S.problems.push(msg);
  say(msg);
}

const REFUSAL_WORDS: Record<CallerRefusal, string> = {
  unknown: "CodeWorks doesn't know this session.",
  box: 'This session runs on another box, whose bridge CodeWorks does not serve.',
  'not-ours': "CodeWorks didn't start this session.",
  ended: 'This session has ended.',
};

/** Is this one of the feature's own /api/mod/<id>/ addresses (the bridge's)? */
const isModRoute = (req: FastifyRequest, id: string) => (req.routeOptions?.url ?? '').startsWith(`/api/mod/${id}/`);

/**
 * The /api/mod/<id>/ check the loader does so no feature writes its own, in two steps. First, in the scope's onRequest
 * (so before the body is read and before any hook or handler of the feature's own): the hook key, from this box (401).
 * Second, in the preHandler, once the body is there: the session it names is the caller's (guardIngest again with the
 * session id) and a running session CodeWorks started (403). Both send the refusal and return the reply, so nothing after
 * them runs.
 */
async function modKeyCheck(ctx: Ctx, req: FastifyRequest, reply: FastifyReply, quiet = false): Promise<FastifyReply | void> {
  if (quiet) { if (!ingestAllowed(req, ctx.sessions)) { noteQuiet(req); return reply.code(401).send({ error: 'unauthorized' }); } return; }
  if (!guardIngest(ctx, req, 'bridge')) return reply.code(401).send({ error: 'unauthorized' });
}

/**
 * Refusals of a feature that sets `modQuietRefusals`, counted apart from Claude Code's hearing figures (a program a session runs
 * inherits the session's settings and may send without a key; that must not raise "calls refused for a wrong key").
 */
const quietRefused = new Map<string, number>();
const noteQuiet = (req: FastifyRequest) => { const id = (req.routeOptions?.url ?? '').split('/')[3] ?? ''; quietRefused.set(id, (quietRefused.get(id) ?? 0) + 1); };
/** How many calls to a feature's quiet bridge routes were turned away since CodeWorks started. */
export const quietRefusals = (id: string): number => quietRefused.get(id) ?? 0;
async function modSessionCheck(ctx: Ctx, req: FastifyRequest, reply: FastifyReply, claimed?: (body: unknown) => string, quiet = false): Promise<FastifyReply | void> {
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  let sid = typeof body.sessionId === 'string' ? body.sessionId.slice(0, 64) : '';
  if (claimed) { try { const c = claimed(req.body); sid = typeof c === 'string' ? c.slice(0, 64) : ''; } catch { sid = ''; } }
  if (quiet) { if (!ingestAllowed(req, ctx.sessions, sid)) { noteQuiet(req); return reply.code(401).send({ error: 'unauthorized' }); } }
  else if (!guardIngest(ctx, req, 'bridge', sid)) return reply.code(401).send({ error: 'unauthorized' });
  const why = callerRefusal(ctx.sessions.get(sid));
  if (why) return reply.code(403).send({ error: REFUSAL_WORDS[why] });
  hearing(ctx).noteHeard('bridge', sid);
}

/**
 * Starts a feature's service (when it has one and none runs). It may return its stop function or a promise of it; a throw,
 * a rejection or a start taking over loaderTimeouts.step is listed once, the switch stays on, and the feature goes on
 * without it (featureInfos says "notRunning"). A stop function that arrives after the timeout is called at once.
 */
async function startService(e: Entry): Promise<void> {
  if (!S.ctx || e.stop || !e.feature.service) return;
  let started: Promise<unknown> | undefined;
  try {
    started = Promise.resolve(e.feature.service(S.ctx, e.handle));
    const stop = await within(started, loaderTimeouts.step, 'its service start');
    e.stop = typeof stop === 'function' ? (stop as () => void | Promise<void>) : () => undefined;
    e.serviceError = undefined;
  } catch (err) {
    e.serviceError = (err as Error).message;
    void started?.then((late) => { if (typeof late === 'function') void Promise.resolve((late as () => unknown)()).catch(() => undefined); }, () => undefined);
    noteProblem(`${e.dir}/${e.id}: its service didn't start: ${e.serviceError}`);
  }
}

async function stopService(e: Entry): Promise<void> {
  const stop = e.stop;
  e.serviceError = undefined;
  if (!stop) return;
  e.stop = undefined;
  try { await within(stop(), loaderTimeouts.stop, 'its service stop'); } catch (err) { say(`${e.dir}/${e.id}: its service didn't stop cleanly: ${(err as Error).message}`); }
}

/**
 * Loads the features of this edition: migrate (every start, on or off), the route probe, then (through the returned
 * route plugin, registered by buildApp) their routes in their own scopes. `problems` lists every feature refused and
 * why; the route plugin adds to the same list for a route CodeWorks already has or that fails in the real app. A feature's
 * migrate (if it returns a promise) and routes set-up that take over loaderTimeouts.step are refused; a migrate that is
 * plainly synchronous can't be interrupted. `opts.root` and `opts.ext` point at another tree (tests).
 */
export async function loadFeatures(ctx: Ctx, opts: { root?: string; ext?: 'ts' | 'js' } = {}): Promise<{ routes: RoutePlugin; problems: string[] }> {
  await stopFeatures();
  S.ctx = ctx;
  S.state = readState(ctx);
  S.entries = [];
  S.problems = [];
  const found = await discoverFeatures({ home: !isClean(), ...opts });
  S.problems.push(...found.problems);
  for (const p of found.problems) say(`not loaded: ${p}`);
  for (const f of found.found) {
    const e: Entry = { id: f.folder, feature: f.feature, dir: f.dir, handle: makeHandle(f.folder, f.feature), routes: [], modUrls: [] };
    S.entries.push(e);
    if (f.feature.migrate) {
      try {
        const r = f.feature.migrate(ctx.db) as unknown;
        if (r && typeof (r as { then?: unknown }).then === 'function') await within(r, loaderTimeouts.step, 'its migrate');
      } catch (err) {
        refuse(e, `its migrate failed: ${(err as Error).message}`);
        // Its bridge addresses still answer the marked 404 ("off"), so a session's bridge goes quiet instead of seeing a plain miss.
        if (f.feature.routes) { try { e.modUrls = modUrlsOf(e.id, await probeRoutes(e, ctx)); } catch { /* none then */ } }
      }
    }
  }
  // Route probe, A to Z: refuse a bad URL, or one an earlier feature has.
  const taken = new Map<string, string>();
  for (const e of S.entries) {
    if (e.refused || !e.feature.routes) continue;
    try {
      const seen = await probeRoutes(e, ctx);
      e.modUrls = modUrlsOf(e.id, seen);
      const bad = seen.map((r) => routeProblem(e.id, r.url, r.method)).find((p) => p);
      if (bad) { refuse(e, bad); continue; }
      const clash = seen.find((r) => taken.has(`${r.method} ${r.url}`));
      if (clash) { refuse(e, `${clash.method} ${clash.url} is already a route of the feature ${taken.get(`${clash.method} ${clash.url}`)}`); continue; }
      for (const r of seen) taken.set(`${r.method} ${r.url}`, e.id);
      e.routes = seen;
    } catch (err) { refuse(e, `its routes failed: ${(err as Error).message}`); }
  }

  const routes: RoutePlugin = async (app: FastifyInstance, c: Ctx) => {
    for (const e of S.entries) {
      if (e.refused || !e.feature.routes) continue;
      const clash = e.routes.find((r) => app.hasRoute({ method: r.method as 'GET', url: r.url }));
      if (clash) { refuse(e, `${clash.method} ${clash.url} is already a route of CodeWorks`); continue; }
      try {
        await app.register(async (scope) => {
          // While off (or refused), every route of the feature answers the marked 404 before its handler runs.
          scope.addHook('onRequest', async (req, reply) => {
            if (!featureOn(e.id)) return offReply(reply, e.id);
            if (isModRoute(req, e.id)) return modKeyCheck(c, req, reply, e.feature.modQuietRefusals === true);
          });
          scope.addHook('preHandler', async (req, reply) => {
            if (isModRoute(req, e.id)) return modSessionCheck(c, req, reply, e.feature.modClaimedSession?.bind(e.feature), e.feature.modQuietRefusals === true);
          });
          // Caught here, inside the scope: an error that left this plugin would stay in Fastify and stop ready()/listen().
          try { await within(e.feature.routes!(scope, c, e.handle), loaderTimeouts.step, 'its routes set-up'); } catch (err) { refuse(e, `its routes couldn't be registered: ${(err as Error).message}`); }
        });
      } catch (err) { refuse(e, `its routes couldn't be registered: ${(err as Error).message}`); }
    }
    // A refused feature's bridge addresses answer the marked 404 too (those that exist already, because the feature
    // failed half way through registering, are shut by the scope's own gate).
    for (const e of S.entries) {
      if (!e.refused) continue;
      for (const url of e.modUrls) {
        if (app.hasRoute({ method: 'POST', url })) continue;
        try { await app.register(async (scope) => { scope.post(url, async (_req, reply) => offReply(reply, e.id)); }); } catch { /* nothing more to do */ }
      }
    }
  };
  return { routes, problems: S.problems };
}

/** Takes every feature away: stops their services and forgets them (they answer nothing, `featureOn` is false). */
export async function unloadFeatures(): Promise<void> {
  await stopFeatures();
  S.entries = [];
}

/**
 * loadFeatures that cannot fail: if loading the features throws, CodeWorks starts with no features, the reason is in
 * `problems` and in the log (and in `ctx.health.lastError`), and the route plugin adds nothing.
 */
export async function loadFeaturesSafely(ctx: Ctx, opts: { root?: string; ext?: 'ts' | 'js' } = {}): Promise<{ routes: RoutePlugin; problems: string[] }> {
  try { return await loadFeatures(ctx, opts); } catch (err) {
    await unloadFeatures().catch(() => undefined);
    const msg = `Features couldn't be loaded, so CodeWorks starts without any: ${(err as Error).message}`;
    S.problems = [msg];
    say(msg);
    ctx.health.lastError = { message: msg.slice(0, 300), at: Date.now() };
    return { routes: async () => undefined, problems: S.problems };
  }
}

/** Starts the services of the features that are on, and the prune: a minute after start, then hourly. Called once at start (plugins.ts). */
export async function startFeatureServices(ctx: Ctx): Promise<void> {
  S.ctx = ctx;
  for (const e of S.entries) if (isOnNow(e)) await startService(e);
  if (!S.pruneTimer) {
    const prune = () => void pruneFeatureStores().catch((err) => say(`prune failed: ${(err as Error).message}`));
    S.pruneTimer = setInterval(prune, PRUNE_EVERY_MS);
    S.pruneTimer.unref();
    S.pruneFirst = setTimeout(() => { S.pruneFirst = null; prune(); }, PRUNE_FIRST_MS);
    S.pruneFirst.unref();
  }
}

/** Stops every feature's service and the prune timer (shutdown, tests). Saved data and switches stay. */
export async function stopFeatures(): Promise<void> {
  if (S.pruneTimer) { clearInterval(S.pruneTimer); S.pruneTimer = null; }
  if (S.pruneFirst) { clearTimeout(S.pruneFirst); S.pruneFirst = null; }
  await Promise.all(S.entries.map((e) => stopService(e))); // together, each against a short timeout, so a shutdown is never held up
}

/** The loaded features of this edition (the ones the loader didn't refuse), one list A to Z by id. */
export function allFeatures(): readonly ServerFeature[] {
  return S.entries.filter((e) => !e.refused).map((e) => e.feature);
}

/** Why features were refused or left out so far, for logs and tests. */
export function featureProblems(): readonly string[] { return S.problems; }

/** Is this feature on now: always for group 'none'; the group's switch for Education; else its own switch or its starting state. */
export function featureOn(id: string): boolean {
  const forced = onForTests?.(id);
  if (forced !== undefined) return forced;
  const e = entryOf(id);
  if (!e && Object.hasOwn(CORE_SWITCHES, id)) return S.state.on[id] ?? CORE_SWITCHES[id]![edKey()];
  return !!e && isOnNow(e);
}

/**
 * The program's own parts that are switched as features (their code is not in the feature folders: plugins.ts gates their
 * routes, ws.ts their sockets, index.ts the box list), with each one's starting state (the same as its folder's
 * defaultOn; server/test/featureLoader.test.ts compares them). When the loader has no entry for one (it fell back to "no
 * features" at start, or hasn't loaded yet), it keeps the edition's starting state instead of going off: on the home box
 * Android, OpenClaw and Other boxes then run as they did before they had switches.
 */
export const CORE_SWITCHES: Readonly<Record<string, { home: boolean; clean: boolean }>> = {
  'android-tools': { home: true, clean: false },
  openclaw: { home: true, clean: false },
  'remote-boxes': { home: true, clean: false },
};

/**
 * How GET /api/features names those three when the loader has no entry for them (each matches its folder's title and
 * description; server/test/editionRoutes.test.ts compares them): the web then shows them as the server runs them.
 */
export const CORE_INFO: Readonly<Record<string, { title: string; description: string }>> = {
  'android-tools': { title: 'Android tools', description: 'Phone, Logcat and Android builds windows, the phone badge, New project › Android app and Mobile test flows, for building Android apps on a test phone or an emulator.' },
  openclaw: { title: 'OpenClaw', description: 'An OpenClaw column on the Control page and its gateway in Tools & connectors: status, settings with secrets hidden, paired devices, logs and checked settings changes, for an OpenClaw installed on this server.' },
  'remote-boxes': { title: 'Other boxes', description: 'Run sessions on other computers on your network over SSH: Settings › Other boxes and a Where choice in New session.' },
};

/** Tests only: what featureOn answers for the ids `fn` names (undefined: the loader's own answer). Returns the earlier one. */
let onForTests: ((id: string) => boolean | undefined) | null = null;
export function setFeatureOnForTests(fn: ((id: string) => boolean | undefined) | null): ((id: string) => boolean | undefined) | null {
  if (!process.env.VITEST) throw new Error('setFeatureOnForTests is for tests only');
  const was = onForTests;
  onForTests = fn;
  return was;
}

export function featureHandle(id: string): FeatureHandle {
  const e = entryOf(id);
  return e ? e.handle : { id, isOn: () => false, settings: () => undefined };
}

/** Every store of every loaded feature (Delete project and Take everything with me read only this list). */
export function featureStores(): Array<{ feature: string; store: FeatureStore }> {
  return S.entries.filter((e) => !e.refused).flatMap((e) => (e.feature.stores ?? []).map((store) => ({ feature: e.id, store })));
}

/** Runs every store's `prune` (on or off features alike: keeping time is a promise about saved data). One failure doesn't stop the rest. */
export async function pruneFeatureStores(now = Date.now()): Promise<Array<{ feature: string; store: string; removed: number }>> {
  const out: Array<{ feature: string; store: string; removed: number }> = [];
  const ctx = S.ctx;
  if (!ctx) return out;
  for (const { feature, store } of featureStores()) {
    if (!store.prune) continue;
    try { out.push({ feature, store: store.name, removed: await store.prune(ctx, now) }); } catch (err) { say(`${feature}: pruning "${store.name}" failed: ${(err as Error).message}`); }
  }
  return out;
}

/** Calls `fn` whenever a feature turns on or off (a switch, or the Education group's). Returns the function that stops it. */
export function onFeatureChange(fn: (id: string, on: boolean) => void): () => void {
  S.listeners.add(fn);
  return () => { S.listeners.delete(fn); };
}

/** What GET /api/features sends: every feature found (refused ones with their reason), A to Z. */
export function featureInfos(): FeatureInfo[] {
  // The loader fell back to "no features" (or hasn't loaded): the program's own switched parts are listed in the state
  // featureOn gives them, so the web shows what the server runs. No switch: setFeatureOn needs the loader. (A loader
  // that did load, from a folder without them, lists only what it found.)
  const core: FeatureInfo[] = S.entries.length ? [] : Object.keys(CORE_SWITCHES).map((id) => ({
    id, title: CORE_INFO[id]?.title ?? id, description: CORE_INFO[id]?.description ?? '', group: 'add', edition: 'both',
    on: featureOn(id), switchable: false,
  }));
  const loaded = S.entries.map((e): FeatureInfo => ({
    id: e.id, title: e.feature.title, description: e.feature.description, group: e.feature.group, edition: e.feature.edition,
    on: isOnNow(e), switchable: !e.refused && e.feature.group !== 'none' && e.feature.group !== 'edu',
    ...(e.refused ? { problem: e.refused } : {}),
    ...(e.feature.needs !== undefined ? { needs: e.feature.needs } : {}),
    ...(!e.refused && isOnNow(e) && e.serviceError && !e.stop ? { notRunning: e.serviceError } : {}),
  }));
  return core.length ? [...loaded, ...core].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) : loaded;
}

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** Saves a changed switch state, then starts or stops the services that changed, tells the listeners and every browser. */
function change(mutate: (next: FeatureState) => void): Promise<void> {
  const run = async () => {
    const ctx = S.ctx;
    if (!ctx) throw httpError(503, 'Features are not loaded yet.');
    const before = new Map(S.entries.map((e) => [e.id, isOnNow(e)]));
    // Saved first: if the save fails the switch in memory is left as it was and the error reaches the caller.
    const next: FeatureState = { on: { ...S.state.on }, groups: { ...S.state.groups } };
    mutate(next);
    ctx.kv.set(STATE_KEY, next);
    S.state = next;
    for (const e of S.entries) {
      const now = isOnNow(e);
      if (now === before.get(e.id)) continue;
      if (now) await startService(e); else await stopService(e);
      for (const fn of [...S.listeners]) { try { fn(e.id, now); } catch (err) { say(`a change listener failed: ${(err as Error).message}`); } }
    }
    ctx.bus.broadcast({ t: 'features' });
  };
  const next = S.queue.then(run, run);
  S.queue = next.catch(() => undefined);
  return next;
}

/** Turns one feature's own switch on or off. Throws an error with a statusCode and plain message when it has none. */
export function setFeatureOn(id: string, on: boolean): Promise<void> {
  const e = entryOf(id);
  if (!e) return Promise.reject(httpError(404, 'No such feature.'));
  if (e.refused) return Promise.reject(httpError(400, `${e.feature.title} was not loaded: ${e.refused}`));
  if (e.feature.group === 'none') return Promise.reject(httpError(400, `${e.feature.title} is always on: it has no switch.`));
  if (e.feature.group === 'edu') return Promise.reject(httpError(400, 'Education has one switch for all its features.'));
  return change((next) => {
    // Only changed values are saved: a switch back at its starting state is forgotten.
    if (on === (e.feature.defaultOn?.[edKey()] ?? false)) delete next.on[id]; else next.on[id] = on;
  });
}

/** Turns the Education group's one switch on or off. */
export function setGroupOn(group: string, on: boolean): Promise<void> {
  if (group !== 'edu') return Promise.reject(httpError(400, 'Only Education has a switch of its own for the whole group.'));
  return change((next) => {
    if (on === EDU_DEFAULT[edKey()]) delete next.groups.edu; else next.groups.edu = on;
  });
}

/** A feature's settings value now, and its starting value; undefined when it has no settings or is off or unknown. */
export function readFeatureSettings(id: string): { value: unknown; defaults: unknown } | undefined {
  const e = entryOf(id);
  if (!e || e.refused || !e.feature.settings || !isOnNow(e)) return undefined;
  return { value: e.handle.settings(), defaults: e.feature.settings.defaults };
}

/** Checks (through the feature's own parse) and saves a feature's settings. Throws with a statusCode: 404 unknown/off/no settings, 400 bad input. */
export function writeFeatureSettings(id: string, input: unknown): unknown {
  const e = entryOf(id);
  const ctx = S.ctx;
  if (!e || !ctx || e.refused || !e.feature.settings || !isOnNow(e)) throw httpError(404, 'Not found');
  if (JSON.stringify(input ?? null).length > FEATURE_SETTINGS_MAX) throw httpError(413, `Those settings are too big: the most is ${FEATURE_SETTINGS_MAX / 1024} KB.`);
  let parsed: unknown;
  try { parsed = e.feature.settings.parse(input); } catch (err) { throw httpError(400, (err as Error).message || 'Those settings are not valid.'); }
  ctx.kv.set(settingsKey(id), parsed);
  ctx.bus.broadcast({ t: 'features' });
  return parsed;
}

/** Ids of the features on now (POST /api/mod/features: what the bridge's parts ask at a session's start). */
export function featuresOn(): string[] {
  return S.entries.filter((e) => isOnNow(e)).map((e) => e.id);
}
