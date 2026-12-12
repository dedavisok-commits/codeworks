import fs from 'node:fs';
import { createRequire } from 'node:module';
import type { CDPSession, Page } from 'playwright-core';
import { isCodeWorksAddress } from '../../services/browser.js';
import { guardWebSockets } from '../../lib/pageWebSockets.js';
import { looksLikeAction, withoutSecrets } from '../../services/pageCapture.js';
import { AXE_TAGS, HTML_MAX, MAX_NODES, MAX_RULES, trimAxe, type A11yResult } from './axe.js';

/**
 * The run of the Accessibility check: open one page of the person's own project in a page borrowed from CodeWorks' own
 * server browser (BrowserHub.withPage, the Browser window's browser: no new browser, nothing that shows it is automated), let it
 * settle, run axe-core in it and give back the trimmed answer. It only reads: requests that carry data, and ones that look like
 * actions (logout, delete...), are refused; every wait has a limit, so a page that hangs is cut off. It is NOT read-only in the strict
 * sense: page.route never sees redirect hops, GETs go out with the shared profile's cookies and the page's own scripts run. Popups
 * the page opens are closed by the hub (adoptPopup).
 */

export class A11yError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export const LOAD_MS = 20_000;
export const SETTLE_MS = 600;
/** Everything from the first request to the answer, hung pages included. */
export const TOTAL_MS = 45_000;
export const RUN_MS = 25_000;

export interface PageCheck extends A11yResult {
  url: string;
  finalUrl: string;
  title: string;
  checkedAt: string;
  notes: string[];
}

export interface CheckOptions {
  url: string;
  /** Called with the address the page really ended up at (after redirects): a refusal text, or null to go on. */
  allowFinal(finalUrl: URL): Promise<string | null>;
  loadMs?: number;
  runMs?: number;
}

let axeSource: Promise<string> | null = null;
/** axe-core's script from node_modules, read once, off the event loop. */
export function axeScript(): Promise<string> {
  axeSource ??= fs.promises.readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8').catch((e) => { axeSource = null; throw e; });
  return axeSource;
}

/**
 * Runs in the page (as a string: no compiler help inside the page). Cuts axe's answer on the page's side so little travels:
 * the most serious MAX_RULES rules plus one (so trimAxe can tell rules were left out) and MAX_NODES elements each, strings cut. trimAxe checks it all again on the server's side.
 */
export const AXE_RUNNER = `async (o) => {
  const cut = (s, n) => String(s == null ? '' : s).slice(0, n);
  const r = await axe.run(document, { runOnly: { type: 'tag', values: o.tags }, resultTypes: ['violations', 'incomplete'], iframes: false, elementRef: false });
  // Most serious first, so a cut keeps those; one past the cap, so the server can see that rules were left out.
  const rank = { critical: 0, serious: 1, moderate: 2, minor: 3 };
  const order = (v) => (v.impact in rank ? rank[v.impact] : 4);
  const map = (list) => list.slice().sort((a, b) => order(a) - order(b)).slice(0, o.maxRules + 1).map((v) => ({
    id: cut(v.id, 80), impact: v.impact || null, help: cut(v.help, 200), description: cut(v.description, 300), helpUrl: cut(v.helpUrl, 300),
    tags: (v.tags || []).slice(0, 12).map((t) => cut(t, 30)), count: v.nodes.length,
    nodes: v.nodes.slice(0, o.maxNodes).map((n) => ({
      target: cut((n.target || []).map((t) => (Array.isArray(t) ? t.join(' ') : t)).join(' '), 300), html: cut(n.html, o.htmlMax), message: cut(n.failureSummary, 400),
    })),
  }));
  return JSON.stringify({ version: axe.version, violations: map(r.violations), incomplete: map(r.incomplete) });
}`;

const firstLine = (err: unknown) => String((err as Error)?.message ?? err).split('\n')[0].replace(/^[\w.]+: /, '').trim();

function withTimeout<T>(p: Promise<T>, ms: number, err: () => Error): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, reject) => { t = setTimeout(() => reject(err()), ms); })]).finally(() => clearTimeout(t));
}

/** Runs `expression` in a world of its own (the page's scripts can neither see nor change axe or its answer). No world, no run: never the page's own world. */
async function evaluate(cdp: CDPSession | null, expression: string): Promise<string> {
  if (cdp) {
    let contextId: number | undefined;
    try {
      const { frameTree } = await cdp.send('Page.getFrameTree');
      contextId = (await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'codeworks-a11y' })).executionContextId;
    } catch { contextId = undefined; }
    if (contextId !== undefined) {
      const res = await cdp.send('Runtime.evaluate', { expression, contextId, returnByValue: true, awaitPromise: true });
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description?.split('\n')[0] ?? res.exceptionDetails.text);
      return String(res.result.value ?? '');
    }
  }
  throw new A11yError(502, "The check needs a separate script world in the browser and couldn't get one, so it was not run (running it inside the page's own world is not safe).");
}

function loadFailure(err: unknown, url: string, budget: number): A11yError {
  const msg = firstLine(err);
  let host = url;
  try { host = new URL(url).host; } catch { /* keep the text */ }
  if ((err as Error)?.name === 'TimeoutError' || /Timeout \d+ms exceeded/i.test(msg)) return new A11yError(504, `${host} did not finish answering within ${Math.round(budget / 1000)} s.`);
  if (/ERR_BLOCKED_BY_CLIENT/.test(msg)) return new A11yError(403, 'The browser refused to open that page, or the page tried to go somewhere CodeWorks does not allow.');
  if (/ERR_CONNECTION_REFUSED/.test(msg)) return new A11yError(502, `${host} refused the connection (is the server still running?).`);
  if (/Download is starting/i.test(msg)) return new A11yError(502, 'That address downloads a file instead of showing a page.');
  return new A11yError(502, `Couldn't open ${withoutSecrets(url).slice(0, 200)}: ${msg.slice(0, 200)}`);
}

/** Opens `o.url` in `page` (a fresh page from BrowserHub.withPage), runs axe-core and returns the trimmed answer. Throws A11yError (403 refused, 502 failed to load, 504 too slow). */
export async function checkPage(page: Page, o: CheckOptions): Promise<PageCheck> {
  const loadMs = o.loadMs ?? LOAD_MS;
  const runMs = o.runMs ?? RUN_MS;
  const notes: string[] = [];
  let held = 0;
  page.on('dialog', (d) => void (d.type() === 'beforeunload' ? d.accept() : d.dismiss()).catch(() => undefined));
  await page.route('**/*', async (route) => {
    const req = route.request();
    let u: URL | null = null;
    try { u = new URL(req.url()); } catch { /* not an address */ }
    // A page of ours never reaches CodeWorks' own ports, and only reads: no POSTs, nothing that looks like logout or delete.
    if (u && /^https?:$/.test(u.protocol) && isCodeWorksAddress(u)) { held++; return route.abort('accessdenied'); }
    const m = req.method();
    if ((m === 'GET' || m === 'HEAD' || m === 'OPTIONS') && !(u && looksLikeAction(u))) return route.fallback();
    held++;
    return route.abort('accessdenied');
  });
  await guardWebSockets(page, { allow: 'none' }); // no live connections (lib/pageWebSockets.ts says why not page.routeWebSocket)
  let cdp: CDPSession | null = null;
  try { cdp = await page.context().newCDPSession(page); } catch { cdp = null; }
  // A service worker could otherwise send the page's requests itself, out of reach of the guard above.
  if (cdp) { try { await cdp.send('Network.enable'); await cdp.send('Network.setBypassServiceWorker', { bypass: true }); } catch { /* best effort */ } }
  const where = async (): Promise<URL> => {
    let fu: URL;
    try { fu = new URL(page.url()); } catch { throw new A11yError(502, 'The page did not open.'); }
    if (fu.protocol !== 'http:' && fu.protocol !== 'https:') throw new A11yError(502, 'The page did not open (the browser showed an error page instead).');
    if (isCodeWorksAddress(fu)) throw new A11yError(403, 'The page went on to CodeWorks itself, which its own browser may not open.');
    const why = await o.allowFinal(fu);
    if (why) throw new A11yError(403, why);
    return fu;
  };
  try {
    return await withTimeout((async () => {
      let resp: Awaited<ReturnType<Page['goto']>>;
      try { resp = await page.goto(o.url, { waitUntil: 'domcontentloaded', timeout: loadMs }); } catch (err) { throw loadFailure(err, o.url, loadMs); }
      await where();
      const status = resp?.status();
      if (status !== undefined && status >= 400) throw new A11yError(502, `The page answered ${status}${resp?.statusText() ? ` ${resp.statusText()}` : ''}, so it was not checked.`);
      await page.waitForLoadState('networkidle', { timeout: Math.min(8000, loadMs) }).catch(() => undefined);
      const loaded = await page.waitForLoadState('load', { timeout: 5000 }).then(() => true, () => false);
      if (!loaded) notes.push('The page was still loading when it was checked; what had loaded by then was checked.');
      await page.waitForTimeout(SETTLE_MS);
      await where();
      const src = await axeScript();
      const arg = JSON.stringify({ tags: AXE_TAGS, maxRules: MAX_RULES, maxNodes: MAX_NODES, htmlMax: HTML_MAX });
      const expression = `${src}\n;(${AXE_RUNNER})(${arg})`;
      let raw: string;
      try {
        raw = await withTimeout(evaluate(cdp, expression), runMs, () => new A11yError(504, `The page was too busy to be checked within ${Math.round(runMs / 1000)} s.`));
      } catch (err) {
        if (err instanceof A11yError) throw err;
        if (/crash|Target .*closed/i.test(firstLine(err))) throw new A11yError(502, 'The page crashed while it was being checked.');
        if (/destroyed|navigat|detached|Cannot find context/i.test(firstLine(err))) throw new A11yError(502, 'The page moved on to another page while it was being checked. Try again once it has stopped loading.');
        throw new A11yError(502, `The check could not run on this page: ${firstLine(err).slice(0, 160)}`);
      }
      const end = await where();
      let result: A11yResult;
      try { result = trimAxe(raw); } catch (err) { throw new A11yError(502, (err as Error).message); }
      if (result.truncated) notes.push(`Long lists were cut: the ${MAX_RULES} most serious rules, and ${MAX_NODES} elements for each.`);
      if (held) notes.push(`Held back ${held} request${held === 1 ? '' : 's'} that would have sent data or done something; the check only reads.`);
      notes.push('Only this page, as it showed after loading, was checked. Frames inside it, other pages and what shows only after a click are not covered.');
      let title = '';
      try { title = (await page.title()).slice(0, 200); } catch { /* gone */ }
      return { ...result, url: withoutSecrets(o.url), finalUrl: withoutSecrets(end.href), title, checkedAt: new Date().toISOString(), notes };
    })(), o.loadMs !== undefined || o.runMs !== undefined ? loadMs + runMs + 10_000 : TOTAL_MS, () => new A11yError(504, 'The check took too long and was stopped.'));
  } finally {
    // A page that hung must not hold the check: each step of the clean-up gets a few seconds, then the page is left to be closed.
    const brief = (p: Promise<unknown>) => withTimeout(p.catch(() => undefined), 3000, () => new Error('slow')).catch(() => undefined);
    await brief(page.goto('about:blank', { timeout: 2500 }));
    await brief(cdp?.detach() ?? Promise.resolve());
  }
}
