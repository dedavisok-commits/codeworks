/**
 * Who sets a session's terminal size when several CodeWorks windows show it: this terminal's side. The server's side is TermSizes in
 * server/src/services/termBridge.ts.
 *
 * One terminal is in charge, and tmux has its size. Only real use takes charge: a key typed or a click or tap in the
 * terminal, or Fit here. Its CodeWorks window coming to the front, or the tablet waking up, is not use. Refits (a rotation, a reload, a layout change, another text size, the window coming back to the front)
 * only resize the session from the terminal in charge. A terminal that
 * isn't in charge draws the session at its real size, never at its own: tmux's lines drawn into fewer columns wrap into
 * garbage. Bigger than its window, that is scaled down to fit; then it offers Fit here.
 *
 * One refit doesn't count (2026-10-31): the on-screen keyboard opening while a question is open. It would shrink the session,
 * and a short session scrolls Claude's picker out of reach just when it is being answered. Nobody took charge and nothing
 * was used, so this doesn't touch who is in charge: the terminal goes on asking for the size it had (`keep`), draws scaled to
 * fit meanwhile, and asks for what fits once the keyboard is down or the question has gone.
 */

/** A terminal size in character cells. */
export interface Cells { cols: number; rows: number }

/** What a terminal tells the server about its size: '1' + this JSON. `claim`: real use, it takes charge. */
export interface SizeMsg extends Cells { claim?: true }

export const sameCells = (a: Cells | null, b: Cells | null): boolean => !!a && !!b && a.cols === b.cols && a.rows === b.rows;

export interface DrawPlan {
  /** The size xterm draws at: the session's (tmux's) once known, else what fits the window. */
  size: Cells | null;
  /** Below 1, the terminal is scaled down by this to fit its window. */
  scale: number;
  /** Not in charge and not drawn at this window's size: offer to take the size. */
  fitHere: boolean;
}

/** How a terminal draws the session, given tmux's size (`real`), what fits its window (`fit`, null while hidden). */
export function drawPlan(real: Cells | null, fit: Cells | null, mine: boolean): DrawPlan {
  return {
    size: real ?? fit,
    scale: real && fit ? Math.min(1, fit.cols / real.cols, fit.rows / real.rows) : 1,
    fitHere: !mine && !!real && !!fit && !sameCells(real, fit),
  };
}

/**
 * What fits a terminal's window, from what the fit addon proposes. The addon divides the host's computed height by a
 * row's, but the host is box-sizing: border-box (terminal.css), so that height includes the host's 4 px top padding:
 * when the rows left less than 4 px over, it proposed a row more than the window holds, and the last row ran past the
 * bottom (2 px in portrait at 900 x 1480). The rows are held to the host's content height (`room`) at xterm's row height
 * (`row`), both in CSS px; within a hundredth of a pixel still fits (floating point makes 132 / 8.8 come out 14.999…).
 * The columns stay the addon's and never pass the window: it keeps 14 px free for the scrollbar but counts the 6 px of
 * left padding as room too, so the last column can sit up to 6 px under the scrollbar while it shows (it hides itself);
 * holding them too would cost a column at most widths. Unmeasured (NaN) or not even one row tall, the proposal stands.
 */
export function fitInside(proposed: Cells, room: number, row: number): Cells {
  const rows = Math.floor((room + 0.01) / row);
  return rows >= 1 && rows < proposed.rows ? { cols: proposed.cols, rows } : proposed;
}

/** How long a claim the server hasn't answered still counts: carried by the next socket, and holding back repeats. */
export const ASK_MS = 15_000;

/** One terminal's part in who is in charge of its session's size. `send` returns false when the socket isn't open. */
export class SizeCharge {
  /** The server says this terminal is in charge. */
  mine = false;
  /** tmux's size ('c' size frames). */
  real: Cells | null = null;
  /** What fits this terminal's window now; null while it is hidden. */
  fit: Cells | null = null;
  /** In charge through real use (or by coming back to a charge it had), not just by opening first. */
  private firm = false;
  /** When real use asked for the charge without an answer yet (0: no such claim). */
  private asking = 0;
  /** The size this terminal last asked for (its socket's URL, a refit, a claim). */
  private sent: Cells | null = null;
  /** What fitted before the keyboard came up over an open question: asked for instead of what fits now. */
  private kept: Cells | null = null;

  /** `resume`: this browser tab's terminal was in charge before the page reloaded. */
  constructor(private send: (m: SizeMsg) => boolean, private resume = false) {}

  /**
   * A socket opens with `size` in its URL. `lead`: ask for the charge back (this terminal had it). `claim`: real use
   * asked for it while the socket was down or before the answer came (a tap on the tablet that just woke). Both last
   * until the server answers, through failed attempts.
   */
  connecting(size: Cells): { lead: boolean; claim: boolean } {
    this.resume ||= this.mine;
    if (!this.asked()) this.asking = 0;
    const claim = this.asking > 0;
    this.mine = false;
    this.firm = this.resume || claim;
    this.sent = size;
    return { lead: this.resume, claim };
  }

  /** The server's word: this terminal is, or is not, in charge. */
  charge(mine: boolean): void {
    this.resume = false;
    this.asking = 0;
    this.mine = mine;
    if (mine) this.report(); // its window may have changed size while its claim was on the way
    else this.firm = false;
  }

  /** tmux's size. */
  size(cols: number, rows: number): void { this.real = { cols, rows }; }

  /**
   * What fits the window now (null while hidden). In charge, the session follows it, unless `keep`: the window is only
   * shorter for the moment (see the top of this file).
   */
  refit(fit: Cells | null, keep = false): void {
    if (!keep) this.kept = null;
    else this.kept ??= this.fit;
    this.fit = fit;
    this.report();
  }

  /** The size to ask for: what fits, or what fitted before the keyboard. */
  wants(fit: Cells | null = this.fit): Cells | null { return this.kept ?? fit; }

  /** Real use (a key, a click or tap): take charge, unless it is already firmly ours. */
  use(): void {
    if ((!this.mine || !this.firm) && !this.asked()) this.claim();
  }

  /** Take charge at what fits now (Fit here asks even when in charge, e.g. after tmux capped the size). */
  claim(): void {
    const size = this.wants();
    if (!size) return;
    if (this.send({ ...size, claim: true })) { this.sent = size; this.firm = true; }
    if (!this.mine) this.asking = Date.now(); // an answer is due; if the socket can't bring one, the next socket asks
  }

  plan(): DrawPlan { return drawPlan(this.real, this.fit, this.mine); }

  /** A claim is waiting for its answer, and recent enough to still count. */
  private asked(): boolean { return this.asking > 0 && Date.now() - this.asking < ASK_MS; }

  private report(): void {
    const size = this.wants();
    if (this.mine && size && !sameCells(size, this.sent) && this.send({ ...size })) this.sent = size;
  }
}
