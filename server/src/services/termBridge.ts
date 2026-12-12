import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { TMUX_SOCKET } from '../config.js';
import { refuseLiveTmuxUnderTest } from './tmux.js';

/**
 * One browser terminal = one tmux *control-mode* client (`tmux -C attach`).
 *
 * Why control mode instead of a pty running `tmux attach`: a normal tmux client redraws its screen, so the outer
 * terminal (xterm.js) never receives the scrolled-off lines and has no real scrollback or search. Control mode hands
 * us the pane's raw output bytes (`%output %<pane> …`), so xterm.js interprets exactly what Claude Code wrote and keeps
 * a native 10,000-line scrollback. Input goes back as `send-keys -H` (hex bytes). The session's size is not this
 * client's business: these clients never size themselves (tmux then leaves them out of its size choice), and TermSizes
 * below sets it from the one terminal in charge.
 */

/** Decode tmux control-mode escaping: bytes < 0x20 and backslash arrive as \ooo octal. */
export function unescapeOutput(s: Buffer): Buffer {
  const out = Buffer.allocUnsafe(s.length);
  let j = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === 0x5c && i + 3 < s.length && isOct(s[i + 1]) && isOct(s[i + 2]) && isOct(s[i + 3])) {
      out[j++] = ((s[i + 1] - 48) << 6) | ((s[i + 2] - 48) << 3) | (s[i + 3] - 48);
      i += 3;
    } else out[j++] = c;
  }
  return out.subarray(0, j);
}
function isOct(c: number | undefined) { return c !== undefined && c >= 48 && c <= 55; }

/** Split input into `send-keys -H` commands (hex bytes), chunked to keep command lines short. */
export function sendKeysCommands(target: string, data: Buffer, chunk = 512): string[] {
  const cmds: string[] = [];
  for (let i = 0; i < data.length; i += chunk) {
    const hex = [...data.subarray(i, i + chunk)].map((b) => b.toString(16).padStart(2, '0')).join(' ');
    cmds.push(`send-keys -t ${target} -H ${hex}`);
  }
  return cmds;
}

export interface BridgeEvents {
  data(text: string): void;
  size(cols: number, rows: number): void;
  exit(reason: string): void;
}

type Pending = { lines: string[]; resolve: (lines: string[]) => void; reject: (e: Error) => void };

/** Every control client this process started whose tmux client process hasn't exited yet (closeControlClients). */
const running = new Set<ChildProcessWithoutNullStreams>();

/**
 * At shutdown (index.ts): detach every terminal connection this CodeWorks opened and wait for their tmux clients to exit,
 * so none is left running after it (the service keeps its other processes alive across a restart, KillMode=process). A
 * client left behind once kept CodeWorks' tmux from finishing its exit, and no session could start (services/tmuxHeal.ts).
 * One still running after `ms` gets SIGKILL. Returns how many were still running then.
 */
export async function closeControlClients(ms = 1500): Promise<number> {
  const procs = [...running];
  const exited = procs.map((p) => new Promise<void>((r) => { if (p.exitCode !== null || p.signalCode !== null) r(); else p.once('exit', () => r()); }));
  for (const p of procs) { try { if (!p.stdin.writableEnded) p.stdin.end('detach-client\n'); } catch { /* gone */ } }
  await Promise.race([Promise.all(exited), new Promise((r) => setTimeout(r, ms).unref())]);
  const left = procs.filter((p) => p.exitCode === null && p.signalCode === null);
  for (const p of left) { try { p.kill('SIGKILL'); } catch { /* gone */ } }
  return left.length;
}

export class ControlClient {
  private proc: ChildProcessWithoutNullStreams;
  private buf: Buffer = Buffer.alloc(0);
  private decoder = new StringDecoder('utf8');
  private queue: Pending[] = [];
  private inBlock: Pending | null = null;
  private blockNum = '';
  private captureP: Pending | null = null;
  private captured = false;
  private paneId = '';
  private seeded = false;
  private early: string[] = [];
  private closed = false;

  constructor(private session: string, private ev: BridgeEvents) {
    const env = { ...process.env };
    delete env.TMUX;
    refuseLiveTmuxUnderTest(TMUX_SOCKET);
    this.proc = spawn('tmux', ['-L', TMUX_SOCKET, '-C', 'attach-session', '-t', `=${session}`], { env, stdio: 'pipe' });
    const proc = this.proc;
    running.add(proc);
    proc.on('exit', () => running.delete(proc));
    proc.on('error', () => running.delete(proc));
    this.proc.stdout.on('data', (d: Buffer) => this.onData(d));
    // tmux may exit between our check and a write (EPIPE): an unhandled stream error would crash the service.
    this.proc.stdin.on('error', () => this.finish('tmux client closed'));
    this.proc.stdout.on('error', () => undefined);
    this.proc.stderr.on('data', () => undefined);
    this.proc.on('exit', () => this.finish('tmux client exited'));
    this.proc.on('error', (e) => this.finish(e.message));
  }

  /**
   * Seed scrollback + screen at the session's size as tmux has it, then start streaming. `cols`×`rows` (the browser's)
   * stand in only if tmux's answer can't be read: sizing the session is TermSizes' job, never a viewer's by opening.
   */
  async start(cols: number, rows: number): Promise<void> {
    const info = (await this.command(`display-message -p -t =${this.session}: "#{pane_id} #{pane_width} #{pane_height} #{cursor_x} #{cursor_y} #{alternate_on} #{mouse_any_flag} #{mouse_button_flag} #{mouse_standard_flag} #{mouse_sgr_flag} #{mouse_utf8_flag} #{keypad_flag} #{keypad_cursor_flag} #{cursor_flag} #{pane_current_command}"`))[0] ?? '';
    const [paneId, w, h, cx, cy, alt, mAny, mButton, mStd, mSgr, mUtf8, keypad, keypadCursor, cursorOn, command] = info.split(' ');
    this.paneId = paneId;
    const width = Number(w) || cols;
    const height = Number(h) || rows;
    this.ev.size(width, height);
    const capture = this.command(`capture-pane -p -e -S -10000 -t ${paneId}`);
    this.captureP = this.queue[this.queue.length - 1];
    const lines = await capture;
    // Keep exactly `height` lines for the visible screen; everything above is history.
    while (lines.length > height && lines.length && lines[lines.length - 1] === '' && lines.length > height) lines.pop();
    // A capture is only text: also replay the terminal modes the program switched on (alternate screen, mouse,
    // keypad, cursor, bracketed paste), or a multi-line paste arrives as separate lines (= separate prompts).
    const modes = modeSequences({ alt: alt === '1', mouseAny: mAny === '1', mouseButton: mButton === '1', mouseStandard: mStd === '1', mouseSgr: mSgr === '1', mouseUtf8: mUtf8 === '1', keypad: keypad === '1', keypadCursor: keypadCursor === '1', cursor: cursorOn !== '0', command: command ?? '' });
    const seed = modes.before + lines.join('\r\n') + `\x1b[${Number(cy) + 1};${Number(cx) + 1}H` + modes.after;
    this.ev.data(seed);
    this.seeded = true;
    for (const chunk of this.early.splice(0)) this.ev.data(chunk);
  }

  input(data: string) {
    if (!this.paneId || this.closed) return;
    for (const c of sendKeysCommands(this.paneId, Buffer.from(data, 'utf8'))) void this.command(c).catch(() => undefined);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.proc.stdin.end('detach-client\n'); } catch { /* gone */ }
    setTimeout(() => { try { this.proc.kill(); } catch { /* gone */ } }, 500);
  }

  private command(cmd: string): Promise<string[]> {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new Error('closed'));
      this.queue.push({ lines: [], resolve, reject });
      this.proc.stdin.write(cmd.replace(/\n/g, ' ') + '\n');
    });
  }

  private onData(d: Buffer) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    let nl: number;
    while ((nl = this.buf.indexOf(0x0a)) >= 0) {
      const line = this.buf.subarray(0, nl);
      this.buf = this.buf.subarray(nl + 1);
      this.onLine(line);
    }
  }

  private onLine(raw: Buffer) {
    if (this.inBlock) {
      const s = raw.toString('utf8');
      // A block ends only on "%end|%error <time> <same cmd#> <flags>": a pane line that merely starts with "%end" stays data.
      const m = /^%(end|error) \d+ (\d+) \d+$/.exec(s.trimEnd());
      if (m && m[2] === this.blockNum) {
        const p = this.inBlock;
        this.inBlock = null;
        // Output before the capture finished is already in the capture; only later output is replayed.
        if (p === this.captureP) { this.captured = true; this.early = []; }
        if (s.startsWith('%error ')) p.reject(new Error(p.lines.join('\n') || 'tmux error'));
        else p.resolve(p.lines);
      } else this.inBlock.lines.push(s);
      return;
    }
    if (raw[0] !== 0x25) return; // not a notification
    const sp = raw.indexOf(0x20);
    const name = raw.subarray(0, sp < 0 ? raw.length : sp).toString();
    switch (name) {
      case '%begin': {
        // "%begin <time> <cmd#> <flags>": flags 1 = a command this client sent; others (e.g. the attach) are ignored.
        const parts = raw.toString().trim().split(' ');
        this.blockNum = parts[2] ?? '';
        const fromUs = parts[3] === '1';
        this.inBlock = (fromUs && this.queue.shift()) || { lines: [], resolve: () => undefined, reject: () => undefined };
        break;
      }
      case '%output': {
        const rest = raw.subarray(sp + 1);
        const sp2 = rest.indexOf(0x20);
        const pane = rest.subarray(0, sp2).toString();
        if (this.paneId && pane !== this.paneId) return;
        const text = this.decoder.write(unescapeOutput(rest.subarray(sp2 + 1)));
        if (!text) return;
        if (this.seeded) this.ev.data(text);
        else if (this.captured) this.early.push(text); // after the capture, before the seed was sent
        break;
      }
      case '%layout-change': {
        // Ask tmux for the window's size now instead of reading it off the notice: replies come back in the order the
        // questions were asked, after start()'s own answer, so the last size a viewer hears is the size the window has.
        // Read off the notice, an older size could land after a newer one and leave a viewer drawing the old size.
        void this.command(`display-message -p -t =${this.session}: "#{window_width} #{window_height}"`)
          .then((out) => { const [w, h] = (out[0] ?? '').split(' ').map(Number); if (w > 0 && h > 0) this.ev.size(w, h); })
          .catch(() => undefined);
        break;
      }
      case '%exit':
        this.finish('session ended');
        break;
    }
  }

  private finish(reason: string) {
    if (this.closed && this.queue.length === 0) { this.ev.exit(reason); return; }
    this.closed = true;
    for (const p of this.queue.splice(0)) p.reject(new Error(reason));
    this.ev.exit(reason);
  }
}

/** A terminal size in character cells. */
export interface Cells { cols: number; rows: number }

/** One browser terminal showing a session, as TermSizes sees it. */
export interface Viewer {
  /** Tell its browser whether it is now the one in charge of the session's size. */
  charge(mine: boolean): void;
}

/** A terminal opening: what fits its window, its browser tab, and whether it had the charge before. */
export interface Joining {
  size: Cells;
  /** Its browser tab (kept across a reload or a remount of the terminal): the same tab opening again takes its own charge over. */
  tab?: string;
  /** It was in charge when its last socket closed (the socket dropped, CodeWorks restarted, the page reloaded). */
  lead?: boolean;
  /** Real use asked for the charge while its socket was down (a tap on the tablet that just woke): a claim. */
  claim?: boolean;
}

interface Group {
  /** The terminals showing the session, each with its browser tab ('' when it gave none). */
  viewers: Map<Viewer, string>;
  /** The terminal whose window sets the size: null before the first one opens, and after it leaves until one is used or opens. */
  owner: Viewer | null;
  /** The owner took charge by real use, or came back to a charge it had: a terminal coming back can't take it. */
  firm: boolean;
  /** Resizes run one at a time, in order (a promise chain); each run asks tmux for the newest size waiting, if any. */
  chain: Promise<void>;
  next: Cells | null;
  /** Resizes not yet run: the group is kept until they have, so a new group can never overtake them. */
  pending: number;
  /** The size last asked of tmux: asking the same again is skipped. */
  asked: Cells | null;
  /** The size the terminal in charge last asked for (before any hold's floor): what the session goes back to when the holds end. */
  wanted: Cells | null;
  /** Open holds (hold()): while any is open, no resize goes below `floor` in either direction. */
  holds: number;
  floor: Cells | null;
  /** The session's size when the first hold began, for going back when nobody in charge has asked for one. */
  before: Cells | null;
}

/**
 * Who sets a tmux session's size when several CodeWorks terminals show it.
 *
 * It used to be tmux's `window-size latest`: every terminal sized its own control client, and opening one (a reload)
 * made it tmux's latest client. A reload on one device resized the session for all of them, and a terminal narrower
 * than the session drew its lines wrapped into garbage. Now one terminal is in charge, and only real use takes charge: a
 * key typed or a click or tap in that terminal, or its Fit here button (the browser sends those as claims; its CodeWorks
 * window coming to the front is not use). Its refits (a rotation, a layout change, another
 * text size) size the session; nobody else's do. A terminal that opens while nobody is in charge takes charge. One that
 * opens while another is in charge doesn't, unless it was used while its socket was down (`claim`: a tap on the tablet
 * that just woke, before its socket was back), it is the same browser tab (a reload or a remount, before its old socket
 * has gone), or it had the
 * charge when its socket closed (`lead`: CodeWorks restarted, and every terminal reconnects in no particular order) and
 * the one in charge only got it by opening first. When the one in charge leaves, nobody takes over until a terminal is
 * used or opens. The browser draws a terminal that isn't in charge at the session's real size
 * (web/src/panels/Terminal/sizing.ts).
 *
 * The size is set with `resize-window`, which also switches that tmux window to `window-size manual`: tmux then ignores
 * every client's own size, so neither a terminal opening nor an SSH attach can change it behind this.
 */
export class TermSizes {
  private groups = new Map<string, Group>();

  /** `readSize` tells the session's real size (for hold()); without it a hold knows only the size last asked. */
  constructor(private resizeWindow: (session: string, cols: number, rows: number) => Promise<unknown>, private readSize?: (session: string) => Promise<Cells | null>) {}

  private group(session: string): Group {
    let g = this.groups.get(session);
    if (!g) {
      g = { viewers: new Map(), owner: null, firm: false, chain: Promise.resolve(), next: null, pending: 0, asked: null, wanted: null, holds: 0, floor: null, before: null };
      this.groups.set(session, g);
    }
    return g;
  }

  /**
   * Keep a session at least `min` big for a while (the question card driving Claude's picker: a narrow or short terminal
   * wraps its hint and scrolls its list, which hides what the driver must read). Only grows: a dimension already bigger
   * stays as it is. While the hold is open every resize (a browser terminal refitting) is lifted to at least `min`, and
   * when the last hold closes the session goes back to the size the terminal in charge last asked for, or, when none
   * did, the size it had before. `resized` says whether the hold changed the size (Claude then needs a moment to redraw).
   * The returned release is safe to call twice.
   */
  async hold(session: string, min: Cells): Promise<{ resized: boolean; release: () => Promise<void> }> {
    const g = this.group(session);
    g.holds++;
    g.floor = { cols: Math.max(g.floor?.cols ?? 0, min.cols), rows: Math.max(g.floor?.rows ?? 0, min.rows) };
    const cur = await (this.readSize?.(session) ?? Promise.resolve(null)).catch(() => null);
    if (g.holds === 1) g.before = cur ?? g.asked;
    const have = cur ?? g.asked;
    const target = have ? { cols: Math.max(have.cols, g.floor.cols), rows: Math.max(have.rows, g.floor.rows) } : g.floor;
    const resized = !have || target.cols !== have.cols || target.rows !== have.rows;
    if (resized) await this.ask(session, g, target);
    let released = false;
    return {
      resized,
      release: async () => {
        if (released) return;
        released = true;
        g.holds--;
        if (g.holds > 0) return;
        g.floor = null;
        const back = g.wanted ?? g.before;
        g.before = null;
        // Nothing was ever asked of tmux (the hold found the session big enough): nothing to give back.
        try { if (back && g.asked && (back.cols !== g.asked.cols || back.rows !== g.asked.rows)) await this.ask(session, g, back); } finally { this.drop(session, g); }
      },
    };
  }

  /** A terminal opened. Resolves once tmux has its size if it took charge (at once if it didn't). */
  join(session: string, v: Viewer, j: Joining): Promise<void> {
    const g = this.group(session);
    const tab = j.tab ?? '';
    g.viewers.set(v, tab);
    const ownerTab = g.owner ? g.viewers.get(g.owner) : undefined;
    if (j.claim) return this.take(session, g, v, j.size, true);
    if (g.owner && tab && ownerTab === tab) return this.take(session, g, v, j.size, g.firm || !!j.lead);
    if (!g.owner) return this.take(session, g, v, j.size, !!j.lead);
    if (j.lead && !g.firm) return this.take(session, g, v, j.size, true);
    v.charge(false);
    return Promise.resolve();
  }

  /** A terminal closed. Its charge isn't handed on: the session keeps its size until a terminal is used or opens. */
  leave(session: string, v: Viewer): void {
    const g = this.groups.get(session);
    if (!g?.viewers.delete(v)) return;
    if (g.owner === v) { g.owner = null; g.firm = false; }
    this.drop(session, g);
  }

  /** A terminal's window changed size: only the one in charge sizes the session. */
  fit(session: string, v: Viewer, size: Cells): void {
    const g = this.groups.get(session);
    if (g && g.owner === v) void this.resize(session, g, size);
  }

  /** Real use of a terminal: it takes charge (or keeps it, now firmly) and the session takes its size. */
  claim(session: string, v: Viewer, size: Cells): void {
    const g = this.groups.get(session);
    if (g?.viewers.has(v)) void this.take(session, g, v, size, true);
  }

  private take(session: string, g: Group, v: Viewer, size: Cells, firm: boolean): Promise<void> {
    const old = g.owner;
    g.owner = v;
    g.firm = firm;
    if (old !== v) {
      old?.charge(false);
      v.charge(true);
      g.asked = null; // a change of hands always sizes the session, whatever was asked before
    }
    return this.resize(session, g, size);
  }

  /** Ask tmux for `size` after the resizes before it. Resolves once that size, or a newer one, has been asked. */
  private resize(session: string, g: Group, size: Cells): Promise<void> {
    g.wanted = size;
    return this.ask(session, g, g.floor ? { cols: Math.max(size.cols, g.floor.cols), rows: Math.max(size.rows, g.floor.rows) } : size);
  }

  /** Ask tmux for exactly `size`, after the resizes before it (a hold's floor has been applied by the caller). */
  private ask(session: string, g: Group, size: Cells): Promise<void> {
    g.next = size;
    g.pending++;
    g.chain = g.chain.then(async () => {
      const s = g.next;
      g.next = null;
      if (!s || (g.asked && g.asked.cols === s.cols && g.asked.rows === s.rows)) return; // a newer run had it, or tmux has it
      g.asked = s;
      try { await this.resizeWindow(session, s.cols, s.rows); } catch { g.asked = null; /* the session may have just ended: a later size asks again */ }
    }).finally(() => { g.pending--; this.drop(session, g); });
    return g.chain;
  }

  /** Forget a session nobody shows any more, once its resizes have run. */
  private drop(session: string, g: Group) {
    if (!g.viewers.size && !g.pending && !g.holds && this.groups.get(session) === g) this.groups.delete(session);
  }
}

/**
 * Escape sequences that put a fresh xterm into the modes the pane's program had switched on. tmux reports most of
 * them; bracketed paste it does not, so it is switched on for Claude Code (which always uses it).
 */
export function modeSequences(f: { alt: boolean; mouseAny: boolean; mouseButton: boolean; mouseStandard: boolean; mouseSgr: boolean; mouseUtf8: boolean; keypad: boolean; keypadCursor: boolean; cursor: boolean; command: string }): { before: string; after: string } {
  const before = f.alt ? '\x1b[?1049h\x1b[H\x1b[2J' : '';
  let after = '';
  if (f.mouseStandard) after += '\x1b[?1000h';
  if (f.mouseButton) after += '\x1b[?1002h';
  if (f.mouseAny) after += '\x1b[?1003h';
  if (f.mouseUtf8) after += '\x1b[?1005h';
  if (f.mouseSgr) after += '\x1b[?1006h';
  if (f.keypad) after += '\x1b=';
  if (f.keypadCursor) after += '\x1b[?1h';
  after += f.cursor ? '\x1b[?25h' : '\x1b[?25l';
  if (/claude|node/i.test(f.command)) after += '\x1b[?2004h';
  return { before, after };
}
