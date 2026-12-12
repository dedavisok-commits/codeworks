import { describe, it, expect, vi } from 'vitest';
import { drawPlan, fitInside, SizeCharge, type SizeMsg } from './sizing';

// Who sets a session's terminal size when several CodeWorks windows show it: this terminal's side. The server side is server/src/services/termBridge.ts TermSizes.

const c = (cols: number, rows: number) => ({ cols, rows });

describe('drawPlan: how a terminal draws the session', () => {
  it('before tmux has said its size, it draws at what fits its window', () => {
    expect(drawPlan(null, c(49, 30), false)).toEqual({ size: c(49, 30), scale: 1, fitHere: false });
  });

  it('not in charge, a session bigger than the window: drawn at the session\'s size, scaled down to fit, with Fit here', () => {
    // The tablet's Terminal window (49 columns) showing the PC's 225×60 session: never 225-column lines in 49 columns.
    const p = drawPlan(c(225, 60), c(49, 30), false);
    expect(p.size).toEqual(c(225, 60));
    expect(p.scale).toBeCloseTo(49 / 225, 6); // the narrower of 49/225 and 30/60
    expect(p.fitHere).toBe(true);
    expect(drawPlan(c(100, 80), c(100, 40), false).scale).toBe(0.5); // taller: fitted by height
  });

  it('not in charge, a session smaller than the window: drawn at its size, unscaled, with Fit here', () => {
    expect(drawPlan(c(49, 30), c(225, 60), false)).toEqual({ size: c(49, 30), scale: 1, fitHere: true });
  });

  it('not in charge but at exactly this window\'s size: nothing to fit', () => {
    expect(drawPlan(c(120, 40), c(120, 40), false)).toEqual({ size: c(120, 40), scale: 1, fitHere: false });
  });

  it('in charge, the size can differ for a moment (its resize on the way, or capped at 500 columns): no Fit here', () => {
    expect(drawPlan(c(500, 60), c(830, 70), true)).toEqual({ size: c(500, 60), scale: 1, fitHere: false });
    expect(drawPlan(c(120, 40), c(100, 40), true)).toEqual({ size: c(120, 40), scale: 100 / 120, fitHere: false });
  });

  it('hidden (nothing fits): drawn at the session\'s size, unscaled, no Fit here', () => {
    expect(drawPlan(c(225, 60), null, false)).toEqual({ size: c(225, 60), scale: 1, fitHere: false });
  });
});

// The fit addon divides the host's computed height by a row's, and the host is box-sizing: border-box, so that height
// includes the host's 4 px top padding. In portrait at 900 x 1480 the last row ended 2 px past the window (919 vs 917).
describe('fitInside: the rows the window really holds', () => {
  it('a row that only fits into the host\'s top padding is not asked for (the measured 2 px)', () => {
    // Headless Chromium, 16 px rows, an 882 px border box: the addon proposed 882 / 16 = 55 rows (880 px), drawn from
    // 4 px down, so they ended at 884, 2 px past the bottom. The content box (878 px) holds 54.
    expect(fitInside(c(108, 55), 878, 16)).toEqual(c(108, 54));
  });

  it('at every height the rows end inside the content box, and no row that fits is lost', () => {
    for (let box = 880; box < 912; box++) { // two rows' worth of window heights
      const proposed = Math.floor(box / 16); // the addon's count, from the border box
      const { rows } = fitInside(c(108, proposed), box - 4, 16);
      expect(rows * 16).toBeLessThanOrEqual(box - 4);
      expect(rows).toBe(Math.floor((box - 4) / 16));
    }
  });

  it('rows that already fit stay: exactly, and when floating point puts them a hair over', () => {
    expect(fitInside(c(108, 55), 880, 16)).toEqual(c(108, 55)); // 55 rows of 16 px in exactly 880
    expect(fitInside(c(108, 55), 891, 16)).toEqual(c(108, 55));
    expect(132 / 8.8).toBeLessThan(15); // 11 device pixels a row at a pixel ratio of 1.25
    expect(fitInside(c(100, 15), 132, 11 / 1.25)).toEqual(c(100, 15));
  });

  it('the columns stay the addon\'s; unmeasured, or not even one row tall, the proposal stands', () => {
    expect(fitInside(c(108, 55), 878, 16).cols).toBe(108);
    expect(fitInside(c(108, 55), NaN, 16)).toEqual(c(108, 55)); // nothing laid out
    expect(fitInside(c(108, 55), 878, NaN)).toEqual(c(108, 55)); // xterm's row height not readable
    expect(fitInside(c(108, 1), 10, 16)).toEqual(c(108, 1)); // shorter than a row: the addon's minimum of one
  });
});

/** A SizeCharge whose sent messages are kept; `open` false makes sending fail as on a closed socket. */
function charge(resume = false) {
  const sent: SizeMsg[] = [];
  const io = { open: true };
  const s = new SizeCharge((m) => { if (!io.open) return false; sent.push(m); return true; }, resume);
  return { s, sent, io };
}

describe('SizeCharge: this terminal\'s side of who sets the size', () => {
  it('opening: it asks at what fits, and once in charge sends only sizes that changed', () => {
    const { s, sent } = charge();
    expect(s.connecting(c(100, 30))).toEqual({ lead: false, claim: false }); // no charge to come back to, nothing asked
    s.refit(c(100, 30));
    s.charge(true); // took charge at the size it opened with
    s.size(100, 30);
    expect(sent).toEqual([]);
    s.refit(c(90, 30)); // its window got narrower
    s.refit(c(90, 30));
    expect(sent).toEqual([c(90, 30)]);
    expect(s.plan()).toEqual({ size: c(100, 30), scale: 0.9, fitHere: false }); // until tmux has the new size
    s.size(90, 30);
    expect(s.plan()).toEqual({ size: c(90, 30), scale: 1, fitHere: false });
  });

  it('not in charge: a refit (a rotation, a reload, a layout change) sends nothing at all', () => {
    const { s, sent } = charge();
    s.connecting(c(49, 30));
    s.charge(false);
    s.size(225, 60);
    s.refit(c(30, 45)); // rotated
    s.refit(c(49, 30));
    expect(sent).toEqual([]);
    expect(s.plan().fitHere).toBe(true);
  });

  it('real use claims at what fits now, once until the server answers', () => {
    const { s, sent } = charge();
    s.connecting(c(49, 30));
    s.charge(false);
    s.size(225, 60);
    s.refit(c(49, 30));
    s.use(); // a key, a tap
    s.use(); // another key before the answer
    expect(sent).toEqual([{ ...c(49, 30), claim: true }]);
    s.charge(true);
    s.size(49, 30);
    s.use();
    expect(sent).toEqual([{ ...c(49, 30), claim: true }]); // in charge by use: nothing more to say
    s.charge(false); // the PC took it back
    s.use();
    expect(sent).toEqual([{ ...c(49, 30), claim: true }, { ...c(49, 30), claim: true }]);
  });

  it('in charge only because it opened first: the first real use makes it firm (one claim), later use sends nothing', () => {
    const { s, sent } = charge();
    s.connecting(c(100, 30));
    s.charge(true);
    s.refit(c(100, 30));
    s.use();
    s.use();
    expect(sent).toEqual([{ ...c(100, 30), claim: true }]);
  });

  it('a window the server says is in charge reports a size that changed while its claim was on the way', () => {
    const { s, sent } = charge();
    s.connecting(c(49, 30));
    s.charge(false);
    s.refit(c(49, 30));
    s.use();
    s.refit(c(60, 30)); // rotated before the answer: not in charge yet, nothing sent
    expect(sent).toEqual([{ ...c(49, 30), claim: true }]);
    s.charge(true);
    expect(sent).toEqual([{ ...c(49, 30), claim: true }, c(60, 30)]);
  });

  it('hidden (no size fits), nothing is claimed; Fit here always asks, even in charge', () => {
    const { s, sent } = charge();
    s.connecting(c(49, 30));
    s.charge(false);
    s.refit(null);
    s.use();
    s.claim();
    expect(sent).toEqual([]);
    s.refit(c(49, 30));
    s.charge(true);
    s.claim(); // e.g. after tmux capped the size
    expect(sent).toEqual([{ ...c(49, 30), claim: true }]);
  });

  it('a send on a closed socket is not taken for sent: the next refit tries again', () => {
    const { s, sent, io } = charge();
    s.connecting(c(100, 30));
    s.charge(true);
    io.open = false;
    s.refit(c(90, 30));
    io.open = true;
    s.refit(c(90, 30));
    expect(sent).toEqual([c(90, 30)]);
  });

  it('coming back: it asks for the charge back (lead) only if it had it, and the tab\'s memory lasts until the server answers', () => {
    const { s } = charge();
    expect(s.connecting(c(100, 30))).toEqual({ lead: false, claim: false });
    s.charge(true);
    expect(s.connecting(c(100, 30)).lead).toBe(true); // the socket dropped while in charge
    expect(s.connecting(c(100, 30)).lead).toBe(true); // that attempt failed too: still asking
    s.charge(false); // someone else is using it now
    expect(s.connecting(c(100, 30)).lead).toBe(false);

    const reloaded = charge(true); // this tab was in charge before the page reloaded
    expect(reloaded.s.connecting(c(100, 30)).lead).toBe(true);
    expect(reloaded.s.connecting(c(100, 30)).lead).toBe(true); // CodeWorks still starting: the retry asks too
    reloaded.s.charge(false);
    expect(reloaded.s.connecting(c(100, 30)).lead).toBe(false);
  });

  it('a claim the socket could not deliver (a tap on the tablet before its socket was back) goes with the next socket, if recent', () => {
    const { s, sent, io } = charge();
    s.connecting(c(49, 30));
    s.charge(false);
    s.refit(c(49, 30));
    io.open = false; // the socket is down
    s.use(); // a tap on the tablet that just woke
    expect(sent).toEqual([]);
    expect(s.connecting(c(49, 30))).toEqual({ lead: false, claim: true });
    expect(s.connecting(c(49, 30))).toEqual({ lead: false, claim: true }); // that attempt failed too
    s.charge(true);
    expect(s.connecting(c(49, 30))).toEqual({ lead: true, claim: false }); // answered: now it is a charge to come back to

    // Sent, but the socket dropped before the answer: the same.
    const b = charge();
    b.s.connecting(c(49, 30));
    b.s.charge(false);
    b.s.refit(c(49, 30));
    b.s.use();
    expect(b.sent).toEqual([{ ...c(49, 30), claim: true }]);
    expect(b.s.connecting(c(49, 30)).claim).toBe(true);
  });

  it('an old claim is not carried for ever, and an unanswered one does not block real use for ever', () => {
    let now = 1_000_000;
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const { s, sent, io } = charge();
      s.connecting(c(49, 30));
      s.charge(false);
      s.refit(c(49, 30));
      io.open = false;
      s.use();
      now += 60_000; // a minute later (the owner went back to the PC meanwhile)
      expect(s.connecting(c(49, 30)).claim).toBe(false);
      io.open = true;
      s.charge(false);
      s.use();
      expect(sent).toHaveLength(1); // sent, no answer yet
      s.use();
      expect(sent).toHaveLength(1);
      now += 60_000; // no answer ever came (an older server on the other end)
      s.use();
      expect(sent).toHaveLength(2);
    } finally { spy.mockRestore(); }
  });
});

describe('the on-screen keyboard over an open question', () => {
  const charge = (mine = true) => {
    const sent: SizeMsg[] = [];
    const ch = new SizeCharge((m) => { sent.push(m); return true; });
    ch.connecting(c(100, 41));
    ch.charge(mine);
    ch.refit(c(100, 41));
    sent.length = 0;
    return { ch, sent };
  };

  it('in charge, the keyboard coming up asks for nothing: the session keeps its size, drawn scaled to fit', () => {
    const { ch, sent } = charge();
    ch.size(100, 41);
    ch.refit(c(100, 18), true);
    expect(sent).toEqual([]);
    expect(ch.plan().size).toEqual(c(100, 41));
    expect(ch.plan().scale).toBeCloseTo(18 / 41, 6);
    expect(ch.plan().fitHere).toBe(false);
  });

  it('the keyboard going down asks for what fits then, and only if that changed', () => {
    const { ch, sent } = charge();
    ch.refit(c(100, 18), true);
    ch.refit(c(100, 41));
    expect(sent).toEqual([]);
    ch.refit(c(100, 18), true);
    ch.refit(c(90, 41));
    expect(sent).toEqual([c(90, 41)]);
  });

  it('the question closing with the keyboard still up lets the session follow, as any refit does', () => {
    const { ch, sent } = charge();
    ch.refit(c(100, 18), true);
    ch.refit(c(100, 18));
    expect(sent).toEqual([c(100, 18)]);
  });

  it('keep changes nobody\'s charge: not in charge, it still asks for nothing and takes nothing', () => {
    const { ch, sent } = charge(false);
    ch.refit(c(100, 18), true);
    expect(sent).toEqual([]);
    expect(ch.mine).toBe(false);
  });

  it('real use while it is up takes the size the window had, not the sliver left over the keyboard', () => {
    const { ch, sent } = charge(false);
    ch.refit(c(100, 18), true);
    ch.use();
    expect(sent).toEqual([{ ...c(100, 41), claim: true }]);
  });

  it('a socket opening meanwhile asks for the kept size too', () => {
    const { ch } = charge();
    ch.refit(c(100, 18), true);
    expect(ch.wants(c(100, 18))).toEqual(c(100, 41));
    ch.refit(c(100, 18));
    expect(ch.wants(c(100, 18))).toEqual(c(100, 18));
  });

  it('several refits while it is up keep the first size', () => {
    const { ch, sent } = charge();
    ch.refit(c(100, 18), true);
    ch.refit(c(100, 16), true);
    ch.refit(null, true);
    ch.refit(c(100, 18), true);
    expect(ch.wants()).toEqual(c(100, 41));
    expect(sent).toEqual([]);
  });
});
