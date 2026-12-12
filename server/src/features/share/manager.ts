import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type { Ctx } from '../../ctx.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { isClean } from '../../profile/index.js';
import { LocalSites } from '../../services/localSites.js';
import { listProjectDirs, scanRootsOf } from '../../services/projects.js';
import { validatePort } from '../../services/previewProxy.js';
import { socketOf, startForwarder, type Forwarder, type ForwarderOpts } from './forwarder.js';
import { notHereWhy } from './here.js';
import {
  BODY_MAX, CONFIRM_EVERY_MS, CONFIRM_WAIT_MS, END_WORDS, EXPOSURE_PATHS, LINK_WAIT_MS, MAX_ACTIVE, WATCH_EVERY_MS,
  confirmVerdict, exposureProblems, linkIn, type Answer, type LinkAnswer,
} from './rules.js';
import { end, endLeftOpen, get, insert, open, remove, setState, setWhat, type ShareRow } from './store.js';
import { cloudflaredHelp, findCloudflared, startTunnel, type CloudflaredHelp, type Tunnel, type TunnelSpec } from './tunnel.js';

/**
 * Share's links: make one, watch it, end it. The session's own dev server is treated as possibly hostile, and every step
 * fails closed. Making one, in order:
 *  1. only where Share may work (here.ts: a packed clean CodeWorks in its production service, with none of the home edition's
 *     signs), never on a home server;
 *  2. a row is reserved at once (before anything is awaited), so the limits hold: at most MAX_ACTIVE links, one per project,
 *     port and address; a refusal below takes the reservation back;
 *  3. the port must be this project's own dev server that CodeWorks recognises (Preview's Detected ports), with a listening
 *     socket it can name: never Apache, a port only named, another user's program or CodeWorks itself;
 *  4. cloudflared must be installed and know --allowed-mail (its own help);
 *  5. the exposure check asks the dev server for the files it must never hand out (rules.ts EXPOSURE_PATHS);
 *  6. Share's forwarder (forwarder.ts) starts on a loopback port of its own, closed, in front of the dev server, and cloudflared
 *     (tunnel.ts) is pointed at the forwarder; its link is read from its output;
 *  7. the outside check asks the link for a random nonce path with an ordinary browser's user agent: only a 302/303 to
 *     Cloudflare's sign-in (login.trycloudflare.com/authorize, or <name>.cloudflareaccess.com/cdn-cgi/access/) that never
 *     reached the forwarder opens it (rules.ts confirmVerdict); any other
 *     answer ends the link, and no answer for CONFIRM_WAIT_MS ends it too.
 * A live link ends at its time, when the person stops it, the moment the dev server's socket changes (the forwarder checks on
 * every request, and a watch every WATCH_EVERY_MS), when cloudflared stops, or when CodeWorks stops (the service's stop, and the
 * sandbox's --die-with-parent).
 */

export interface PortCheck { ok: true; what: string; socket?: string }
export interface ShareDeps {
  now(): number;
  /** Why Share can't work on this server (here.ts), or null. */
  notHere(): string | null;
  /** Is this port this project's own recognised dev server? */
  portOf(ctx: Ctx, project: string, port: number): Promise<PortCheck | { ok: false; why: string }>;
  /** The port's listening socket now (forwarder.ts socketOf). */
  socketNow(port: number): Promise<string | null>;
  /** GET http://127.0.0.1:<port><path>, no redirects, at most BODY_MAX of the body; null when nothing answered. */
  ask(port: number, path: string): Promise<Answer | null>;
  /** GET <link><path> from outside, no cookies, no redirects, a browser's user agent; null when it didn't answer. */
  askLink(url: string, path: string): Promise<LinkAnswer | null>;
  cloudflared(): string | null;
  help(bin: string): Promise<CloudflaredHelp>;
  forwarder(o: ForwarderOpts): Promise<Forwarder>;
  start(spec: TunnelSpec, onLine: (l: string) => void, onExit: (code: number | null) => void): Tunnel;
  linkWaitMs: number; confirmWaitMs: number; confirmEveryMs: number; watchEveryMs: number;
}

/** Asks the dev server on this server, as the exposure check does. */
export function askLoopback(port: number, path: string, timeoutMs = 3000): Promise<Answer | null> {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers: { host: `localhost:${port}`, 'user-agent': 'CodeWorks share check' }, timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => { if (body.length < BODY_MAX) body += c; else res.destroy(); });
      const fin = () => resolve({ status: res.statusCode ?? 0, contentType: String(res.headers['content-type'] ?? ''), body: body.slice(0, BODY_MAX) });
      res.on('end', fin); res.on('close', fin);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end();
  });
}

/** An ordinary browser's user agent, so the outside check is answered as a visitor would be. */
export const BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

/** Asks the link from outside: no cookies, no redirect followed, the body not read. */
export function askLinkOutside(url: string, path: string, timeoutMs = 8000): Promise<LinkAnswer | null> {
  return new Promise((resolve) => {
    let u: URL;
    try { u = new URL(url); } catch { resolve(null); return; }
    if (u.protocol !== 'https:') { resolve(null); return; }
    const req = https.request({ host: u.hostname, path, method: 'GET', headers: { 'user-agent': BROWSER_UA, accept: 'text/html,application/xhtml+xml,*/*;q=0.8' }, timeout: timeoutMs }, (res) => {
      const loc = res.headers.location;
      resolve({ status: res.statusCode ?? 0, location: typeof loc === 'string' ? loc : null });
      res.destroy();
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end();
  });
}

export const realDeps: ShareDeps = {
  now: () => Date.now(),
  notHere: () => (isClean() ? notHereWhy() : 'Share works only on a clean CodeWorks server. This server is kept off the public internet.'),
  async portOf(ctx, project, port) {
    if (validatePort(port) === null) return { ok: false, why: `Port ${port} can't be shared (it is CodeWorks' own, a system port, or not a web page).` };
    const sites = new LocalSites({ labels: () => ctx.kv.get<Record<string, string>>('portLabels', {}), projects: () => listProjectDirs(scanRootsOf(ctx.settings.get())) });
    const ports = (await sites.webPorts(project)).ports;
    const p = ports.find((x) => x.port === port);
    if (!p) return { ok: false, why: `Nothing on port ${port} is a web server CodeWorks recognises. Start this project's dev server first.` };
    if (!p.own) return { ok: false, why: `Port ${port} belongs to another project or to none: only this project's own dev server can be shared.` };
    if (p.kind !== 'dev' || p.listedAs !== 'recognised') return { ok: false, why: `Port ${port} is ${p.kind === 'apache' ? 'an Apache site' : 'listed only because it was named'}: only a dev server CodeWorks recognises, run from this project, can be shared.` };
    return { ok: true, what: p.what, ...(p.socket ? { socket: p.socket } : {}) };
  },
  socketNow: (port) => socketOf(port),
  ask: (port, path) => askLoopback(port, path),
  askLink: (url, path) => askLinkOutside(url, path),
  cloudflared: () => findCloudflared(),
  help: (bin) => cloudflaredHelp(bin),
  forwarder: (o) => startForwarder(o),
  start: (spec, onLine, onExit) => startTunnel(spec, onLine, onExit),
  linkWaitMs: LINK_WAIT_MS, confirmWaitMs: CONFIRM_WAIT_MS, confirmEveryMs: CONFIRM_EVERY_MS, watchEveryMs: WATCH_EVERY_MS,
};

/** A refusal with its HTTP status. */
export class ShareRefusal extends Error { constructor(readonly status: number, message: string) { super(message); } }

interface Live { tunnel: Tunnel | null; forwarder: Forwarder | null; timers: NodeJS.Timeout[]; ended: boolean }

const NO_SOCKET = "CodeWorks can't name the listening socket on that port, so it can't tell later whether the same program still holds it. Nothing was shared.";

export class ShareManager {
  private live = new Map<string, Live>();
  private stopped = false;
  constructor(private ctx: Ctx, private deps: ShareDeps = realDeps) {}

  /** The service's start: rows left open by the last CodeWorks are ended (their tunnels died with it). */
  begin(): void { endLeftOpen(this.ctx, this.deps.now()); }

  private changed(): void { try { this.ctx.bus.broadcast({ t: 'share:changed' }); } catch { /* no listeners */ } }

  /** Checks 1 to 5, then starts the link in the background; answers its row (state 'starting'). */
  async create(input: { project: string; port: number; email: string; minutes: number }): Promise<ShareRow> {
    if (this.stopped) throw new ShareRefusal(409, 'Share is stopping.');
    const why = this.deps.notHere();
    if (why) throw new ShareRefusal(404, why);
    // The reservation: checked and written with nothing awaited in between, so two presses at once can't both pass the limits.
    const rows = open(this.ctx);
    if (rows.length >= MAX_ACTIVE) throw new ShareRefusal(409, `${MAX_ACTIVE} links are live already. Stop one first.`);
    if (rows.some((r) => r.project === input.project && r.port === input.port && r.email === input.email)) throw new ShareRefusal(409, 'That person has a live link to this server already.');
    const now = this.deps.now();
    const row: ShareRow = {
      id: crypto.randomBytes(6).toString('hex'), project: input.project, port: input.port, what: '', email: input.email,
      minutes: input.minutes, created: now, endsAt: now + input.minutes * 60_000, state: 'starting', url: '', endedAt: null, endReason: null, note: '',
    };
    insert(this.ctx, row);
    try {
      const port = await this.deps.portOf(this.ctx, input.project, input.port);
      if (!port.ok) throw new ShareRefusal(400, port.why);
      if (!port.socket) throw new ShareRefusal(409, NO_SOCKET);
      const socket = await this.deps.socketNow(input.port);
      if (!socket || socket !== port.socket) throw new ShareRefusal(409, socket ? 'The program on that port changed while CodeWorks looked at it. Nothing was shared.' : NO_SOCKET);
      const bin = this.deps.cloudflared();
      if (!bin) throw new ShareRefusal(409, "cloudflared isn't installed on this server, so no link can be made. Install it with the installer's share option.");
      const help = await this.deps.help(bin);
      if (help.failed) throw new ShareRefusal(409, "CodeWorks couldn't ask this server's cloudflared what it knows (its help didn't finish cleanly), so no link was made. Try again in a moment.");
      if (!help.allowedMail) throw new ShareRefusal(409, "This server's cloudflared is too old for links that ask for an email code (it doesn't know --allowed-mail). Update cloudflared, then try again.");
      const root = await this.deps.ask(input.port, '/');
      if (!root) throw new ShareRefusal(409, `Nothing answered on port ${input.port}.`);
      const answers = [];
      for (const p of EXPOSURE_PATHS) answers.push({ path: p.path, answer: await this.deps.ask(input.port, p.path) });
      const found = exposureProblems(answers);
      if (found.length) throw new ShareRefusal(409, `Not shared: this dev server hands out ${found.join('; ')}. Anyone with the link would get it. Make the server stop serving it, then try again.`);
      if (this.stopped) throw new ShareRefusal(409, 'Share is stopping.');
      if (get(this.ctx, row.id)?.state !== 'starting') throw new ShareRefusal(409, 'The link was stopped before it was made.');
      row.what = port.what.slice(0, 120);
      setWhat(this.ctx, row.id, row.what);
      await this.run(row, bin, socket, help.metrics);
    } catch (e) {
      remove(this.ctx, row.id); // never a link: the reservation goes
      throw e;
    }
    this.changed();
    return row;
  }

  private finish(id: string, reason: keyof typeof END_WORDS, note = ''): void {
    const l = this.live.get(id);
    if (l) {
      if (l.ended) return;
      l.ended = true;
      for (const t of l.timers) { clearTimeout(t); clearInterval(t); }
      void l.tunnel?.stop();
      void l.forwarder?.close();
      this.live.delete(id);
    }
    if (end(this.ctx, id, reason, note, this.deps.now())) this.changed();
  }

  /** Step 6 (the forwarder, then cloudflared), then 7 and the watch in the background. */
  private async run(row: ShareRow, bin: string, socket: string, metrics: boolean): Promise<void> {
    const l: Live = { tunnel: null, forwarder: null, timers: [], ended: false };
    this.live.set(row.id, l);
    try {
      l.forwarder = await this.deps.forwarder({ port: row.port, socket, socketNow: (p) => this.deps.socketNow(p), onChanged: () => this.finish(row.id, 'changed') });
    } catch (e) {
      this.live.delete(row.id);
      throw new ShareRefusal(500, `Share's forwarder couldn't start: ${(e as Error).message}`);
    }
    // Stopped, or Share turned off, while the forwarder was starting: finish() found nothing to close then, so close it
    // here and start no cloudflared; create() takes the row back.
    if (l.ended || this.stopped) {
      this.live.delete(row.id);
      await l.forwarder.close().catch(() => undefined);
      throw new ShareRefusal(409, this.stopped ? 'Share is stopping.' : 'The link was stopped before it was made.');
    }
    let url = '';
    let tail: string[] = [];
    const onLine = (line: string) => {
      tail = [...tail, line].slice(-6);
      if (url) return;
      const found = linkIn(line);
      if (found) { url = found; void this.confirm(row, url, socket); }
    };
    const onExit = () => {
      if (l.ended) return;
      const said = redactThenCut(tail.join('\n'), 300).text;
      this.finish(row.id, url ? 'exited' : 'failed', url ? '' : said ? `cloudflared said: ${said}` : 'cloudflared stopped before it gave a link.');
    };
    try { l.tunnel = this.deps.start({ bin, forwardPort: l.forwarder.port, email: row.email, minutes: row.minutes, metrics }, onLine, onExit); } catch (e) {
      this.finish(row.id, 'failed', (e as Error).message);
      return;
    }
    l.timers.push(setTimeout(() => { if (!url) this.finish(row.id, 'failed', 'cloudflared gave no link in time.'); }, this.deps.linkWaitMs));
  }

  private async confirm(row: ShareRow, url: string, socket: string): Promise<void> {
    const l = this.live.get(row.id);
    if (!l || l.ended || !l.forwarder) return;
    const fwd = l.forwarder;
    setState(this.ctx, row.id, 'checking');
    this.changed();
    const until = this.deps.now() + this.deps.confirmWaitMs;
    for (;;) {
      const nonce = `cw-share-check-${crypto.randomBytes(16).toString('hex')}`;
      fwd.watchFor(nonce);
      const answer = await this.deps.askLink(url, `/${nonce}`);
      if (l.ended) return;
      const v = confirmVerdict(answer, fwd.saw(nonce));
      if (v === 'refused') { this.finish(row.id, fwd.saw(nonce) || (answer && answer.status >= 200 && answer.status < 300) ? 'open' : 'unconfirmed'); return; }
      if (v === 'protected') break;
      if (this.deps.now() >= until) { this.finish(row.id, 'unconfirmed'); return; }
      await new Promise((r) => { const t = setTimeout(r, this.deps.confirmEveryMs); l.timers.push(t); });
      if (l.ended) return;
    }
    // Live from now, for the time picked (counted from now, so the checks don't eat into it).
    fwd.open();
    const endsAt = this.deps.now() + row.minutes * 60_000;
    setState(this.ctx, row.id, 'live', url, endsAt);
    l.timers.push(setTimeout(() => this.finish(row.id, 'expired'), row.minutes * 60_000));
    l.timers.push(setInterval(() => { void this.watch(row, socket); }, this.deps.watchEveryMs));
    this.changed();
  }

  /** The same socket must still hold the port, and the port must still be the project's own dev server, else the link ends. */
  private async watch(row: ShareRow, socket: string): Promise<void> {
    const l = this.live.get(row.id);
    if (!l || l.ended) return;
    let p: Awaited<ReturnType<ShareDeps['portOf']>>;
    try { p = await this.deps.portOf(this.ctx, row.project, row.port); } catch { p = { ok: false, why: '' }; }
    if (!p.ok || p.socket !== socket) this.finish(row.id, 'changed');
  }

  stop(id: string): boolean {
    const r = get(this.ctx, id);
    if (!r || r.state === 'ended') return false;
    this.finish(id, 'stopped');
    return true;
  }
  stopProject(project: string): void { for (const r of open(this.ctx)) if (r.project === project) this.finish(r.id, 'stopped'); }
  /** Every link ends: the service's stop (Share turned off, CodeWorks stopping). */
  async stopAll(): Promise<void> {
    this.stopped = true;
    const parts = [...this.live.values()];
    for (const r of open(this.ctx)) this.finish(r.id, 'restart');
    await Promise.all(parts.flatMap((l) => [l.tunnel?.stop(), l.forwarder?.close()]).map((p) => Promise.resolve(p).catch(() => undefined)));
  }
  liveCount(): number { return this.live.size; }
}

let current: ShareManager | null = null;
export const manager = (): ShareManager | null => current;
export function setManager(m: ShareManager | null): void { current = m; }
