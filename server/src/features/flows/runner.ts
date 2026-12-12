import type { CDPSession, Locator, Page } from 'playwright-core';
import { isCodeWorksAddress } from '../../services/browser.js';
import { guardWebSockets } from '../../lib/pageWebSockets.js';
import { looksLikeAction } from '../../services/pageCapture.js';
import { redact } from '../../services/stepDetail.js';
import { describeStep, describeTarget, checksOf, type Flow, type Step, type Target } from './format.js';

/**
 * Replay: runs a flow's steps in a fresh page borrowed from CodeWorks' own server browser (BrowserHub.withPage, reach "our
 * sites": the Browser window's Chrome, no automation markers). It runs only the nine kinds of step in format.ts, through Playwright's
 * own calls; nothing in the file is ever evaluated. Each step waits for its element (up to STEP_MS), is tried once more after a
 * short pause when it fails, and a failure says "the page changed or the app broke", never a verdict on the work.
 *
 * What it is held to: the flow's own server only (every `go` is a path on the origin the person chose; a step that leaves that
 * origin fails), CodeWorks' own ports aborted, requests that carry data only to that same origin, addresses that look like logging
 * out or deleting aborted, WebSockets to other places closed, service workers bypassed. The whole run has a time limit.
 */

export const STEP_MS = 7000;
export const RUN_MS = 90_000;
const RETRY_PAUSE_MS = 500;
export const MAX_SHOT_BYTES = 1_500_000;

export interface RunResult {
  name: string;
  ok: boolean;
  at: number;
  ms: number;
  steps: number;
  ran: number;
  /** The checks that ran and held (plain words). */
  checks: string[];
  failed?: { index: number; step: string; message: string };
  warnings: string[];
  retried: number;
  finalUrl: string;
  /** Base64 PNG of the page at a failure. */
  screenshot?: string;
}

export interface RunOptions {
  /** The flow's server: scheme, host and port, no path. */
  origin: string;
  /** Values for steps that name a secret. */
  secrets: Record<string, string>;
  stepMs?: number;
  runMs?: number;
}

class StepFailure extends Error {}
/** A step that outlived its hard limit (the page is too busy to answer): never tried again. */
class Busy extends StepFailure {}
function capped<T>(p: Promise<T>, ms: number, why = 'The page was too busy to answer, so the step was stopped.'): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, no) => { t = setTimeout(() => no(new Busy(why)), ms); })]).finally(() => clearTimeout(t));
}
const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split('\n')[0].replace(/^[\w.]+: /, '').trim();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function candidates(page: Page, t: Target): Array<{ how: string; loc: Locator }> {
  const out: Array<{ how: string; loc: Locator }> = [];
  if (t.testId) out.push({ how: 'test id', loc: page.getByTestId(t.testId) });
  if (t.role && t.name) out.push({ how: 'role and name', loc: page.getByRole(t.role as Parameters<Page['getByRole']>[0], { name: t.name, exact: true }) });
  if (t.label) out.push({ how: 'label', loc: page.getByLabel(t.label, { exact: true }) });
  if (t.placeholder) out.push({ how: 'placeholder', loc: page.getByPlaceholder(t.placeholder, { exact: true }) });
  if (t.text) out.push({ how: 'text', loc: page.getByText(t.text, { exact: true }) });
  if (t.css) out.push({ how: 'selector', loc: page.locator(t.css) });
  return out;
}

/** The first way that finds exactly one element, else the first that finds any; waits for one to appear. */
async function find(page: Page, t: Target, ms: number): Promise<{ how: string; loc: Locator }> {
  const end = Date.now() + ms;
  const list = candidates(page, t);
  for (;;) {
    let any: { how: string; loc: Locator } | null = null;
    for (const c of list) {
      const n = await c.loc.count().catch(() => 0);
      if (n === 1) return c;
      if (n > 1 && !any) any = { how: c.how, loc: c.loc.first() };
    }
    if (any) return any;
    if (Date.now() >= end) throw new StepFailure(`Couldn't find ${describeTarget(t)} on the page. The page changed or the app broke.`);
    await sleep(250);
  }
}

async function guardPage(page: Page, origin: string, cdp: CDPSession | null, held: { n: number }) {
  await page.route('**/*', async (route) => {
    const req = route.request();
    let u: URL | null = null;
    try { u = new URL(req.url()); } catch { /* not an address */ }
    if (u && /^https?:$/.test(u.protocol)) {
      if (isCodeWorksAddress(u) || looksLikeAction(u)) { held.n++; return route.abort('accessdenied'); }
      const m = req.method();
      if (!(m === 'GET' || m === 'HEAD' || m === 'OPTIONS') && u.origin !== origin) { held.n++; return route.abort('accessdenied'); }
    }
    return route.fallback();
  });
  // Live connections to the flow's own site only (lib/pageWebSockets.ts says why not page.routeWebSocket).
  await guardWebSockets(page, { allow: 'origin', origin });
  if (cdp) { try { await cdp.send('Network.enable'); await cdp.send('Network.setBypassServiceWorker', { bypass: true }); } catch { /* best effort */ } }
}

async function doStep(page: Page, s: Step, o: Required<Pick<RunOptions, 'origin' | 'secrets'>> & { stepMs: number }): Promise<void> {
  const here = () => { try { return new URL(page.url()); } catch { return null; } };
  switch (s.do) {
    case 'go': {
      const resp = await page.goto(o.origin + s.path, { waitUntil: 'domcontentloaded', timeout: o.stepMs * 2 }).catch((e) => { throw new StepFailure(`Couldn't open ${s.path}: ${firstLine(e).slice(0, 160)}`); });
      const st = resp?.status();
      if (st !== undefined && st >= 400) throw new StepFailure(`${s.path} answered ${st}.`);
      break;
    }
    case 'click': { const { loc } = await find(page, s.target, o.stepMs); await loc.click({ timeout: o.stepMs }).catch((e) => { throw new StepFailure(`Couldn't click ${describeTarget(s.target)}: ${firstLine(e).slice(0, 160)}`); }); break; }
    case 'fill': {
      let value: string;
      if ('secret' in s) {
        if (!(s.secret in o.secrets)) throw new StepFailure(`No value for the secret ${s.secret}: add a line ${s.secret}=... to flows/.secrets.env.`);
        value = o.secrets[s.secret];
      } else value = s.value;
      const { loc } = await find(page, s.target, o.stepMs);
      await loc.fill(value, { timeout: o.stepMs }).catch((e) => { throw new StepFailure(`Couldn't type into ${describeTarget(s.target)}: ${firstLine(e).slice(0, 160)}`); });
      break;
    }
    case 'press': await page.keyboard.press(s.key === 'Space' ? ' ' : s.key); break;
    case 'expectText':
      await page.waitForFunction((t) => document.body && document.body.innerText.includes(t), s.text, { timeout: o.stepMs }).catch(() => { throw new StepFailure(`The text "${s.text.slice(0, 80)}" is not on the page.`); });
      break;
    case 'expectVisible': {
      const { loc } = await find(page, s.target, o.stepMs);
      await loc.waitFor({ state: 'visible', timeout: o.stepMs }).catch(() => { throw new StepFailure(`${describeTarget(s.target)} is not showing.`); });
      break;
    }
    case 'expectAddress': {
      const want = s.path;
      await page.waitForFunction((w) => (w.includes('?') ? location.pathname + location.search : location.pathname) === w, want, { timeout: o.stepMs })
        .catch(() => { const u = here(); throw new StepFailure(`The address is ${u ? u.pathname + u.search : 'unknown'}, not ${want}.`); });
      break;
    }
  }
  const u = here();
  if (u && u.origin !== o.origin) throw new StepFailure(`The page went on to ${u.host}, which is not the server this flow is for.`);
}

/** Runs `flow` in `page` (a fresh page from BrowserHub.withPage). Never throws for a failing step: that is the result. */
export async function runFlow(page: Page, flow: Flow, o: RunOptions): Promise<RunResult> {
  const t0 = Date.now();
  const stepMs = o.stepMs ?? STEP_MS;
  const runMs = o.runMs ?? RUN_MS;
  const held = { n: 0 };
  const warnings: string[] = [];
  const checks: string[] = [];
  let retried = 0, ran = 0;
  let failed: RunResult['failed'];
  page.on('dialog', (d) => void (d.type() === 'beforeunload' ? d.accept() : d.dismiss()).catch(() => undefined));
  let cdp: CDPSession | null;
  try { cdp = await page.context().newCDPSession(page); } catch { cdp = null; }
  try {
    await guardPage(page, o.origin, cdp, held);
    if (!checksOf(flow).length) warnings.push('This flow has no check, so it passes if every step can be done. Add a check (a text on the page, or the address) to make a pass mean something.');
    for (let i = 0; i < flow.steps.length; i++) {
      const s = flow.steps[i];
      const tooLong = `The run took longer than ${Math.round(runMs / 1000)} s and was stopped.`;
      if (Date.now() - t0 > runMs) { failed = { index: i, step: describeStep(s), message: tooLong }; break; }
      try {
        // Each try is cut off at the run's own limit too, and none starts after it (a Busy is never tried again).
        const once = () => {
          const left = runMs - (Date.now() - t0);
          if (left <= 0) throw new Busy(tooLong);
          const cap = stepMs * 3 + 2000;
          const step = doStep(page, s, { origin: o.origin, secrets: o.secrets, stepMs });
          return left < cap ? capped(step, left, tooLong) : capped(step, cap);
        };
        try { await once(); } catch (e) {
          if (!(e instanceof StepFailure) || e instanceof Busy || s.do === 'go' || /not the server this flow is for/.test(e.message)) throw e;
          retried++;
          await sleep(RETRY_PAUSE_MS);
          await once();
        }
        ran++;
        if (s.do === 'expectText' || s.do === 'expectVisible' || s.do === 'expectAddress') checks.push(describeStep(s));
      } catch (e) {
        failed = { index: i, step: describeStep(s), message: redact(e instanceof StepFailure ? e.message : `The step could not run: ${firstLine(e).slice(0, 200)}`).replace(/\s+/g, ' ').slice(0, 400) };
        break;
      }
    }
    let screenshot: string | undefined;
    if (failed) {
      try {
        const png = await page.screenshot({ type: 'png', timeout: 5000 });
        if (png.length <= MAX_SHOT_BYTES) screenshot = png.toString('base64');
        else warnings.push('The picture of the failure was too large to keep.');
      } catch { /* the page may be gone */ }
    }
    if (held.n) warnings.push(`Held back ${held.n} request${held.n === 1 ? '' : 's'} (to CodeWorks itself, to another server with data, or that looked like logging out or deleting).`);
    let finalUrl = '';
    try { const u = new URL(page.url()); finalUrl = u.origin + u.pathname; } catch { /* gone */ }
    return { name: flow.name, ok: !failed, at: t0, ms: Date.now() - t0, steps: flow.steps.length, ran, checks, ...(failed ? { failed } : {}), warnings, retried, finalUrl, ...(screenshot ? { screenshot } : {}) };
  } finally {
    const brief = (p: Promise<unknown>) => Promise.race([p.catch(() => undefined), sleep(3000)]);
    await brief(page.goto('about:blank', { timeout: 2500 }));
    await brief(cdp?.detach() ?? Promise.resolve());
  }
}
