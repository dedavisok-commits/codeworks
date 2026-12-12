import crypto from 'node:crypto';
import { adb, privateIPv4, type Device } from './adb.js';
import type { AndroidDevices } from './devices.js';

/**
 * Pairing a phone over Wireless debugging: with the 6-digit code the owner types (POST /api/android/pair), or with a QR
 * code CodeWorks shows (Android's "Pair device with QR code": the phone announces <name> over mDNS as
 * _adb-tls-pairing._tcp, we pair with the password in the QR). After pairing, adb's mDNS auto-connect brings the
 * phone in by itself; we wait for it.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `adb pair` output → success and the phone's guid (its mDNS serials start with it). */
export function parsePair(out: string): { ok: boolean; guid?: string; message: string } {
  const ok = /Successfully paired/i.test(out);
  const guid = /\[guid=([\w-]{1,80})\]/.exec(out)?.[1];
  const line = out.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '';
  return { ok, guid, message: ok ? 'Paired.' : line ? `Pairing failed: ${line.replace(/^Failed:\s*/i, '').slice(0, 200)}` : 'Pairing failed.' };
}

/** `adb mdns services` → { instance, service, host, port } (IPv4 only). */
export function parseMdns(out: string): Array<{ instance: string; service: string; host: string; port: number }> {
  const res: Array<{ instance: string; service: string; host: string; port: number }> = [];
  for (const line of out.split('\n')) {
    const m = /^(\S+)\s+(_adb[\w.-]*)\s+(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})\s*$/.exec(line.trim());
    if (m) res.push({ instance: m[1], service: m[2].replace(/\.$/, ''), host: m[3], port: Number(m[4]) });
  }
  return res;
}

/** A device that came from this pairing: its address, its guid (mDNS serial), or a new wireless one. */
export function fromHost(d: Device, host: string, guid: string | undefined, before: Set<string>): boolean {
  if (d.state !== 'device') return false;
  if (d.serial.startsWith(host + ':')) return true;
  if (guid && d.serial.startsWith(guid)) return true;
  return d.wireless && !before.has(d.serial);
}

export async function waitForDevice(devs: AndroidDevices, host: string, guid: string | undefined, before: Set<string>, ms: number, stop: () => boolean = () => false): Promise<Device | null> {
  const end = Date.now() + ms;
  while (Date.now() < end && !stop()) {
    const hit = (await devs.refresh()).find((d) => fromHost(d, host, guid, before));
    if (hit) return hit;
    await sleep(500);
  }
  return null;
}

/** `adb connect` output: connected (or already) vs failed. */
export function parseConnect(out: string): { ok: boolean; message: string } {
  const t = out.trim().split('\n').pop()?.trim() ?? '';
  const ok = /^(already )?connected to /i.test(t);
  return { ok, message: t.slice(0, 200) || (ok ? 'Connected.' : 'Could not connect.') };
}

export async function connect(host: string, port: number): Promise<{ ok: boolean; message: string }> {
  const r = await adb(['connect', `${host}:${port}`], { timeoutMs: 15_000 });
  if (r.timedOut) return { ok: false, message: 'The phone did not answer (15 s).' };
  return parseConnect(r.stdout + '\n' + r.stderr);
}

/** Pair with a code; then wait up to 15 s for the phone to connect (or connect to connectPort when given). */
export async function pairWithCode(devs: AndroidDevices, host: string, port: number, code: string, connectPort?: number): Promise<{ ok: boolean; message: string; devices: Device[] }> {
  const before = new Set((await devs.refresh()).map((d) => d.serial));
  const r = await adb(['pair', `${host}:${port}`, code], { timeoutMs: 20_000 });
  const p = parsePair(r.stdout + '\n' + r.stderr);
  if (!p.ok) return { ok: false, message: r.timedOut ? 'The phone did not answer (20 s). Check the address and port.' : p.message, devices: devs.devices };
  if (connectPort) {
    const c = await connect(host, connectPort);
    if (!c.ok) return { ok: false, message: `Paired, but connecting failed: ${c.message}`, devices: await devs.refresh() };
  }
  const d = await waitForDevice(devs, host, p.guid, before, 15_000);
  if (d) return { ok: true, message: `Connected to ${d.model ?? d.serial}.`, devices: await devs.refresh() };
  return { ok: false, message: 'Paired, but the phone has not connected yet. Enter the IP address & port shown on its Wireless debugging screen as the connect port.', devices: await devs.refresh() };
}

/* ---------------- QR pairing ---------------- */

export type QrState = 'waiting' | 'pairing' | 'connected' | 'failed' | 'expired';
export interface QrJob { id: string; name: string; password: string; expiresAt: number; state: QrState; message: string; serial?: string; stopped: boolean }

const ALNUM = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const randomAlnum = (n: number) => Array.from({ length: n }, () => ALNUM[crypto.randomInt(ALNUM.length)]).join('');
const QR_MS = 120_000;

export class QrPairing {
  private jobs = new Map<string, QrJob>();
  constructor(private devs: AndroidDevices, private pollMs = 1000, private connectMs = 15_000) {}

  start(): { id: string; qr: string; name: string; expiresAt: number } {
    // A new code replaces any still waiting: one watcher at a time.
    for (const j of this.jobs.values()) if (j.state === 'waiting') { j.stopped = true; j.state = 'expired'; j.message = 'A newer QR code replaced this one.'; }
    for (const [k, j] of this.jobs) if (Date.now() - j.expiresAt > 10 * 60_000) this.jobs.delete(k);
    const job: QrJob = { id: crypto.randomUUID(), name: `cw-${randomAlnum(8)}`, password: randomAlnum(10), expiresAt: Date.now() + QR_MS, state: 'waiting', message: 'Waiting for the phone to scan the code.', stopped: false };
    this.jobs.set(job.id, job);
    void this.watch(job).catch((e) => { job.state = 'failed'; job.message = `Pairing failed: ${(e as Error).message}`.slice(0, 300); });
    return { id: job.id, qr: `WIFI:T:ADB;S:${job.name};P:${job.password};;`, name: job.name, expiresAt: job.expiresAt };
  }

  get(id: string): { state: QrState; message: string; serial?: string } | null {
    const j = this.jobs.get(id);
    if (!j) return null;
    return { state: j.state, message: j.message, ...(j.serial ? { serial: j.serial } : {}) };
  }

  private async watch(job: QrJob) {
    while (!job.stopped && Date.now() < job.expiresAt) {
      const r = await adb(['mdns', 'services'], { timeoutMs: 3000 }).catch(() => null);
      const hit = r ? parseMdns(r.stdout).find((s) => s.instance === job.name && s.service.startsWith('_adb-tls-pairing._tcp')) : undefined;
      if (hit) {
        if (!privateIPv4(hit.host)) { job.state = 'failed'; job.message = `The phone announced ${hit.host}, which is not a local network address; not pairing.`; return; }
        job.state = 'pairing';
        job.message = `Pairing with ${hit.host}…`;
        const before = new Set((await this.devs.refresh()).map((d) => d.serial));
        const pr = await adb(['pair', `${hit.host}:${hit.port}`, job.password], { timeoutMs: 20_000 });
        const p = parsePair(pr.stdout + '\n' + pr.stderr);
        if (!p.ok) { job.state = 'failed'; job.message = pr.timedOut ? 'The phone did not answer while pairing (20 s).' : p.message; return; }
        job.message = 'Paired. Waiting for the phone to connect…';
        const d = await waitForDevice(this.devs, hit.host, p.guid, before, this.connectMs, () => job.stopped);
        if (d) { job.state = 'connected'; job.serial = d.serial; job.message = `Connected to ${d.model ?? d.serial}.`; }
        else if (!job.stopped) { job.state = 'failed'; job.message = 'Paired, but the phone did not connect. Use "Pair with pairing code" with the connect port, or try again.'; }
        return;
      }
      await sleep(this.pollMs);
    }
    if (job.state === 'waiting') { job.state = 'expired'; if (!job.stopped) job.message = 'The QR code expired (2 minutes). Make a new one.'; }
  }
}
