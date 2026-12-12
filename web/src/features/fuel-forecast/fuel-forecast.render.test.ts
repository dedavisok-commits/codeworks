import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';

// The Fuel forecast's web side (server/src/features/fuel-forecast/): the pill, its card, the two choices and the working.
// Invented stand-ins only. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/fuel-forecast/fuel-forecast.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let status: Record<string, unknown> = {};
let refuse = '';
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts?: { body?: unknown }) => {
      calls.push({ path: p, body: opts?.body });
      if (p === '/api/fuel-forecast/hold') { if (refuse) throw new real.ApiError(403, refuse); return { held: 2 }; }
      if (p === '/api/fuel-forecast') return status;
      return {};
    }),
  };
});

const { default: ForecastPill } = await import('./ForecastPill');
const { feature } = await import('./index');
const { minText, rangeText, pillText, sentence, howText, clockText } = await import('./text');
const { useApp } = await import('../../store/app');

const NOW = Date.now();
const show = { show: true, fromMin: 25, toMin: 60, percent: 70, resetsAt: NOW + 120 * 60_000, readingAt: NOW, widened: false, capped: false, rates: [] };
const account = (o: Record<string, unknown> = {}) => ({ id: '1', name: 'Main', forecast: show, how: [{ text: 'Worked out from 3 readings; the newest is 70% at {0}.', at: [NOW] }, { text: 'Last 30 minutes: 40% to 70%.' }], shares: [{ sessionId: 's1', project: 'alpha', share: 0.55, tokens: 550, waiting: 2, hidden: false, handsOff: false }, { sessionId: 's2', project: 'beta', share: 0.3, tokens: 300, waiting: 0, hidden: false, handsOff: false }, { sessionId: 's3', project: 'gamma', share: 0.15, tokens: 150, waiting: 1, hidden: false, handsOff: false }], note: 'An estimate.', ...o });

beforeEach(() => {
  calls.length = 0; refuse = '';
  status = { now: NOW, accounts: [account()] };
  useApp.setState({ projects: [], showHidden: false, sessions: [{ id: 's1', project: 'alpha', tmux: 'cw-alpha-1', cwd: '/srv/projects/alpha', status: 'working' }, { id: 's2', project: 'beta', cwd: '/srv/projects/beta', status: 'idle' }, { id: 's3', project: 'gamma', tmux: 'cw-gamma-1', cwd: '/srv/projects/gamma', status: 'needs_input' }], limits: null, limitsByAccount: {} } as never);
});
afterEach(() => cleanup());

describe('the words', () => {
  it('say minutes and hours plainly, as a range', () => {
    expect([minText(25), minText(60), minText(80), minText(120)]).toEqual(['25 min', '1 h', '1 h 20 min', '2 h']);
    expect(rangeText(25, 60)).toBe('about 25 to 60 minutes');
    expect(rangeText(5, 5)).toBe('about 5 min');
    expect(rangeText(50, 130)).toBe('about 50 min to 2 h 10 min');
  });
  it('the pill says nothing unless a forecast shows; the sentence names the range, the reset and who is working', () => {
    expect(pillText([account({ forecast: { show: false, why: 'stale' } }) as never])).toBeNull();
    expect(pillText([account() as never])).toBe('5-hour limit in ~25 to 60 minutes');
    expect(pillText([account() as never, account({ id: '2', name: 'claude2', forecast: { show: false, why: 'x' } }) as never])).toBe('Main: 5-hour limit in ~25 to 60 minutes');
    expect(sentence(account({ forecast: { ...show, capped: true } }) as never, NOW)).toMatch(/about 25 to 60 minutes \(or it resets first\) and it resets in 2 h/);
    expect(sentence(account() as never, NOW, (s) => `<${s.project}>`)).toMatch(/<alpha> 55%, <beta> 30%/);
    expect(sentence(account() as never, NOW)).toBe('At this rate the 5-hour limit runs out in about 25 to 60 minutes and it resets in 2 h. 3 sessions are working: alpha 55%, beta 30%, gamma 15%.');
  });
  it('the working writes raw times in the browser\'s own clock', () => {
    expect(howText({ text: 'newest {0}, before {1}, none {2}.', at: [NOW, NOW - 60_000] })).toBe(`newest ${clockText(NOW)}, before ${clockText(NOW - 60_000)}, none .`);
    expect(howText({ text: 'no times' })).toBe('no times');
  });
  it('plugs into the top bar', () => {
    expect(feature.slots?.map((s) => s.slot)).toEqual(['topbar.item']);
  });
});

describe.skipIf(!reactDevBuild)('the pill and its card', () => {
  it('draws nothing while there is no forecast', async () => {
    status = { now: NOW, accounts: [account({ forecast: { show: false, why: 'resets-first' } })] };
    const { container } = render(createElement(ForecastPill));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/fuel-forecast')).toBe(true));
    expect(container.textContent).toBe('');
  });

  it('with a forecast: the pill, the sentence, "Pause which?" with each session, and the working on request', async () => {
    render(createElement(ForecastPill));
    const pill = await screen.findByTestId('forecast-pill');
    expect(pill.textContent).toContain('5-hour limit in ~25 to 60 minutes');
    expect(pill.getAttribute('aria-label')).toMatch(/Fuel forecast/);
    fireEvent.click(pill);
    expect((await screen.findByTestId('forecast-sentence')).textContent).toMatch(/runs out in about 25 to 60 minutes/);
    expect(screen.getByText('Pause which?')).toBeTruthy();
    expect(screen.getAllByTestId('forecast-session')).toHaveLength(3);
    expect(screen.queryByTestId('forecast-how-text')).toBeNull();
    fireEvent.click(screen.getByTestId('forecast-how'));
    expect(screen.getByTestId('forecast-how-text').textContent).toContain('Worked out from 3 readings; the newest is 70% at');
    expect(screen.getByTestId('forecast-card').textContent).toContain('A forecast, not a limit');
  });

  it('Hold its queue asks the server, says how many were held; a session with none waiting has it off', async () => {
    render(createElement(ForecastPill));
    fireEvent.click(await screen.findByTestId('forecast-pill'));
    const holds = await screen.findAllByTestId('forecast-hold');
    expect((holds[1] as HTMLButtonElement).disabled).toBe(true); // beta has none waiting
    fireEvent.click(holds[0]);
    await waitFor(() => expect(calls.find((c) => c.path === '/api/fuel-forecast/hold')).toBeTruthy());
    expect(calls.find((c) => c.path === '/api/fuel-forecast/hold')!.body).toEqual({ sessionId: 's1' });
    expect((await screen.findByTestId('forecast-said')).textContent).toMatch(/^Held 2 jobs of .*alpha/);
  });

  it("the server's refusal shows as it is", async () => {
    refuse = "Only you can hold a session's queue, in CodeWorks. The call came from a Claude session.";
    render(createElement(ForecastPill));
    fireEvent.click(await screen.findByTestId('forecast-pill'));
    fireEvent.click((await screen.findAllByTestId('forecast-hold'))[0]);
    await screen.findByText(/Only you can hold/);
  });

  it('Stop it now sends Esc only to a session that is working; one with no terminal, or waiting on a question, has it off', async () => {
    render(createElement(ForecastPill));
    fireEvent.click(await screen.findByTestId('forecast-pill'));
    const stops = await screen.findAllByTestId('forecast-stop');
    expect((stops[1] as HTMLButtonElement).disabled).toBe(true); // beta: no terminal and idle
    expect((stops[2] as HTMLButtonElement).disabled).toBe(true); // gamma: has a terminal but is waiting on a question: Esc would close it unread
    expect((stops[0] as HTMLButtonElement).disabled).toBe(false);
    expect(stops[0].getAttribute('aria-label')).toMatch(/cut a step short/);
    fireEvent.click(stops[0]);
    await waitFor(() => expect(calls.find((c) => c.path === '/api/sessions/cw-alpha-1/keys')?.body).toEqual({ keys: ['Escape'] }));
    expect(screen.getByTestId('forecast-card').textContent).toContain('can cut a step short');
  });
});

describe.skipIf(!reactDevBuild)('names, desks and hidden sessions', () => {
  it('two sessions of one project are told apart by the label every other list uses', async () => {
    useApp.setState({
      projects: [{ name: 'course', path: '/srv/projects/course' }],
      sessions: [{ id: 's1', project: 'course', tmux: 'cw-course-1', cwd: '/srv/projects/course/lab-a', status: 'working' }, { id: 's2', project: 'course', tmux: 'cw-course-2', cwd: '/srv/projects/course/lab-b', status: 'working' }],
    } as never);
    status = { now: NOW, accounts: [account({ shares: [{ sessionId: 's1', project: 'course', share: 0.6, tokens: 6, waiting: 1, hidden: false, handsOff: false }, { sessionId: 's2', project: 'course', share: 0.4, tokens: 4, waiting: 1, hidden: false, handsOff: false }] })] };
    render(createElement(ForecastPill));
    fireEvent.click(await screen.findByTestId('forecast-pill'));
    const text = (await screen.findByTestId('forecast-card')).textContent ?? '';
    expect(text).toContain('course › lab-a · 60%');
    expect(text).toContain('course › lab-b-2 · 40%');
    expect(screen.getAllByTestId('forecast-stop').map((b) => b.getAttribute('aria-label'))).toEqual(['Stop course › lab-a now. This can cut a step short.', 'Stop course › lab-b-2 now. This can cut a step short.']);
    expect(screen.getByTestId('forecast-sentence').textContent).toContain('course › lab-a 60%, course › lab-b-2 40%');
  });

  it('an automatic desk is listed with no buttons; a hidden session is left out unless hidden ones are shown', async () => {
    status = { now: NOW, accounts: [account({ shares: [
      { sessionId: 's1', project: 'alpha', share: 0.5, tokens: 5, waiting: 1, hidden: false, handsOff: true },
      { sessionId: 's2', project: 'beta', share: 0.3, tokens: 3, waiting: 1, hidden: true, handsOff: false },
      { sessionId: 's3', project: 'gamma', share: 0.2, tokens: 2, waiting: 1, hidden: false, handsOff: false },
    ] })] };
    render(createElement(ForecastPill));
    fireEvent.click(await screen.findByTestId('forecast-pill'));
    await screen.findByTestId('forecast-card');
    expect(screen.getAllByTestId('forecast-session')).toHaveLength(2); // beta is hidden
    expect(screen.getAllByTestId('forecast-hold')).toHaveLength(1); // the desk has none
    expect(screen.getByTestId('forecast-card').textContent).toContain('automatic desk: no buttons');
    cleanup();
    useApp.setState({ showHidden: true } as never);
    render(createElement(ForecastPill));
    fireEvent.click(await screen.findByTestId('forecast-pill'));
    await screen.findByTestId('forecast-card');
    expect(screen.getAllByTestId('forecast-session')).toHaveLength(3);
  });

  it('a forecast that cannot be read says so, small, instead of vanishing', async () => {
    status = null as never;
    render(createElement(ForecastPill));
    await screen.findByTestId('forecast-error');
  });
});
