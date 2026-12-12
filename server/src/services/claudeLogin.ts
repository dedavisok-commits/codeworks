import { execFile, spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import { clearLoginCache, loginState } from './accounts.js';

/**
 * Sign in to Claude from the page (clean edition only): the Welcome page's
 * third step and Settings › Sign in to Claude. Behind the button CodeWorks runs Claude Code's own sign-in on the server,
 * `claude auth login --claudeai`, which prints the address of Anthropic's sign-in page ("If the browser didn't open,
 * visit: https://...") and waits for the code that page gives back ("Paste code here if prompted >"). The page shows the
 * address, the owner signs in there with their own Claude account and pastes the code; CodeWorks hands it to the waiting
 * sign-in (its standard input) and reads `claude auth status` to show who is signed in.
 *
 * With the School sign-in path on (features/school-signin/), Settings may instead start `claude auth login --console`, for
 * an Anthropic Console account: the same address-then-code steps, by Claude Code's own help (not tried with a real one).
 *
 * Checked on Claude Code 2.1.311: a good code exits 0; a bad one exits 1 with "Login failed: That code wasn't accepted".
 * One sign-in runs at a time, and one left waiting is ended after 10 minutes. The code and the address are never logged.
 */
export type SpawnLike = (cmd: string, args: string[], opts: { env: NodeJS.ProcessEnv; cwd: string; stdio: ['pipe', 'pipe', 'pipe'] }) => ChildProcess;

/** Which sign-in to run: a fixed list, never free text. `console` (an Anthropic Console account) is offered only while the
 *  School sign-in path is on (features/school-signin/mode.ts decides, before start() is called). */
export type LoginMode = 'claudeai' | 'console';
/** The exact arguments for each sign-in. Nothing typed by a person ever joins them (no `--email`, no `--sso`:
 *  features/school-signin/assumptions.ts). */
export const LOGIN_ARGS: Readonly<Record<LoginMode, readonly string[]>> = Object.freeze({
  claudeai: Object.freeze(['auth', 'login', '--claudeai']),
  console: Object.freeze(['auth', 'login', '--console']),
});
const isLoginMode = (m: unknown): m is LoginMode => typeof m === 'string' && Object.prototype.hasOwnProperty.call(LOGIN_ARGS, m);

export interface ClaudeLoginStatus { running: boolean; url?: string; mode?: LoginMode; signedIn: boolean; email?: string; plan?: string }

export const IDLE_MS = 10 * 60 * 1000;
const URL_WAIT_MS = 30_000;
const CODE_WAIT_MS = 60_000;
const URL_RE = /https:\/\/[^\s"'<>]+/;
const SIGN_IN_HOSTS = new Set(['claude.com', 'claude.ai', 'console.anthropic.com', 'platform.claude.com']);

/** The sign-in address from Claude Code's output, only when it is Anthropic's own (never some other link it printed). */
export function signInUrl(text: string): string | null {
  const m = URL_RE.exec(text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''));
  if (!m) return null;
  try {
    const u = new URL(m[0]);
    return u.protocol === 'https:' && SIGN_IN_HOSTS.has(u.hostname) ? u.toString() : null;
  } catch { return null; }
}

/** A code as pasted: spaces and line breaks around it dropped; nothing that could end the line early or run on. */
export function cleanCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const c = raw.trim();
  if (!c || c.length > 2048 || /[\s\x00-\x1f\x7f]/.test(c)) return null;
  return c;
}

export class ClaudeLogin {
  private child: ChildProcess | null = null;
  private url: string | null = null;
  private mode: LoginMode = 'claudeai';
  private idle: NodeJS.Timeout | null = null;
  private exited: Promise<number | null> | null = null;
  private stderr = '';
  private bin: string;
  private spawn: SpawnLike;
  private idleMs: number;

  constructor(opts: { bin?: string; spawn?: SpawnLike; idleMs?: number } = {}) {
    this.bin = opts.bin ?? 'claude';
    this.spawn = opts.spawn ?? (nodeSpawn as unknown as SpawnLike);
    this.idleMs = opts.idleMs ?? IDLE_MS;
  }

  /** The environment the sign-in runs with: the server's home folder, no browser to open (the owner's own browser opens
   *  the address), and Claude Code's default config folder (never CLAUDE_CONFIG_DIR). */
  private env(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: os.homedir(), BROWSER: '/bin/true' };
    delete env.CLAUDE_CONFIG_DIR;
    return env;
  }

  private touch(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), this.idleMs);
    this.idle.unref();
  }

  /** End a sign-in that is waiting (left idle, or replaced). */
  stop(): void {
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    const c = this.child;
    this.child = null; this.url = null; this.exited = null;
    if (c && c.exitCode === null) {
      try { c.kill('SIGTERM'); } catch { /* gone */ }
      // One stuck past its polite stop is ended for good, never left running.
      const force = setTimeout(() => { if (c.exitCode === null && c.signalCode === null) { try { c.kill('SIGKILL'); } catch { /* gone */ } } }, 5000);
      force.unref();
    }
  }

  running(): boolean { return !!this.child && this.child.exitCode === null; }

  /** Start a sign-in (or hand back the address of the one already waiting, when it is the same kind). A mode outside
   *  the fixed list is refused here too, whatever the route checked. */
  async start(mode: LoginMode = 'claudeai'): Promise<{ url: string }> {
    if (!isLoginMode(mode)) throw new Error('Pick Claude account or Anthropic Console account.');
    if (this.running() && this.url && this.mode === mode) { this.touch(); return { url: this.url }; }
    this.stop();
    const child = this.spawn(this.bin, [...LOGIN_ARGS[mode]], { env: this.env(), cwd: os.homedir(), stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    this.mode = mode;
    // A sign-in that ends while the code is written to it (EPIPE) must not take the whole service down: nothing else
    // listens for its standard input's errors, and its exit says how it went.
    child.stdin?.on('error', () => { /* it ended: code() reports the exit */ });
    this.stderr = '';
    this.exited = new Promise((resolve) => { child.once('exit', (code) => resolve(code)); child.once('error', () => resolve(null)); });
    const url = await new Promise<string | null>((resolve) => {
      let out = '';
      const done = (v: string | null) => { clearTimeout(t); child.stdout?.off('data', onData); child.stderr?.off('data', onData); resolve(v); };
      const onData = (d: Buffer) => { out = (out + d.toString('utf8')).slice(-16384); const u = signInUrl(out); if (u) done(u); };
      const t = setTimeout(() => done(null), URL_WAIT_MS);
      child.stdout?.on('data', onData);
      child.stderr?.on('data', onData);
      void this.exited!.then(() => done(signInUrl(out)));
    });
    child.stderr?.on('data', (d: Buffer) => { this.stderr = (this.stderr + d.toString('utf8')).slice(-4096); });
    child.stdout?.resume();
    if (!url || this.child !== child || child.exitCode !== null) {
      if (this.child === child) this.stop();
      throw new Error("Claude Code's sign-in didn't start. Try again in a moment.");
    }
    this.url = url;
    this.touch();
    return { url };
  }

  /** Hand the pasted code to the waiting sign-in and wait for it to finish. */
  async code(raw: unknown): Promise<{ ok: boolean; error?: string }> {
    const code = cleanCode(raw);
    if (!code) return { ok: false, error: 'Paste the code the sign-in page gave you.' };
    const child = this.child;
    if (!child || child.exitCode !== null || !this.exited) return { ok: false, error: 'The sign-in has ended. Press Sign in to Claude to start again.' };
    const exited = this.exited;
    this.touch();
    try { child.stdin?.write(code + '\n'); child.stdin?.end(); } catch { /* it ended: the exit below says so */ }
    const exit = await Promise.race([exited, new Promise<'slow'>((r) => setTimeout(() => r('slow'), CODE_WAIT_MS).unref())]);
    if (this.child === child) this.stop();
    clearLoginCache();
    if (exit === 0) return { ok: true };
    if (exit === 'slow') return { ok: false, error: "The sign-in didn't answer. Press Sign in to Claude to start again." };
    return { ok: false, error: /wasn't accepted|invalid|expired/i.test(this.stderr) ? "That code wasn't accepted. Press Sign in to Claude to start again and paste the new code." : 'The sign-in failed. Press Sign in to Claude to start again.' };
  }

  /** Who is signed in (`claude auth status`, only loggedIn, the email and the plan kept), and whether a sign-in waits. */
  async status(): Promise<ClaudeLoginStatus> {
    const s = await loginState('1', true, this.bin);
    const out: ClaudeLoginStatus = { running: this.running(), signedIn: s.loggedIn };
    if (out.running && this.url) { out.url = this.url; out.mode = this.mode; }
    if (s.loggedIn && s.email) out.email = s.email;
    if (s.loggedIn && s.plan) out.plan = s.plan;
    return out;
  }

  /** Sign out of Claude (Settings › Switch account signs out, then in again). */
  logout(): Promise<void> {
    this.stop();
    return new Promise((resolve) => {
      execFile(this.bin, ['auth', 'logout'], { env: this.env(), cwd: os.homedir(), timeout: 20_000 }, () => { clearLoginCache(); resolve(); });
    });
  }
}

let shared: ClaudeLogin | null = null;
/** The server's one sign-in (one at a time). */
export function claudeLogin(): ClaudeLogin { return (shared ??= new ClaudeLogin()); }
/** Tests: use this one instead. */
export function setClaudeLoginForTests(c: ClaudeLogin | null): void {
  if (!process.env.VITEST) throw new Error('setClaudeLoginForTests is for tests only');
  shared?.stop();
  shared = c;
}
