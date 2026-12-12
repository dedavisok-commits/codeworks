import { describe, it, expect } from 'vitest';
import {
  cardJob, changesOf, cleanJobs, consoleItem, consoleJobsUrl, newestFirst, progressLine, projectName, stepsOf, type ConsoleJob,
} from './consoleJobs';
import { KIND_LABEL, sinceHow, targetOf } from './waiting';
import { useApp } from '../../store/app';
import type { SessionView } from '../../lib/types';

// The console helper's shared parts (B1): reading the server's jobs, which job a session's
// card shows, the progress words and the Needs you row.
// Run:  cd web && NODE_ENV=test npx vitest run src/win/parts/consoleJobs.test.ts

const NOW = 1_800_000_000_000;
const job = (id: string, over: Partial<ConsoleJob> = {}): ConsoleJob => ({
  id, sessionId: 'S1', project: '/srv/www/shop', site: 'Google Cloud Console', url: 'https://console.cloud.google.com/', title: 'Turn on the Maps API', steps: ['Open the project', 'Enable Maps', 'Make a key', 'Save the key'],
  status: 'waiting', createdAt: NOW - 60_000, log: [], ...over,
});

describe('cleanJobs', () => {
  it('takes { jobs } and keeps only well-formed jobs and log lines', () => {
    const good = job('k1', { log: [{ at: 1, kind: 'change', text: 'Turned on Maps' }] });
    const bad = [null, 5, { id: 'k2' }, { ...job('k3'), status: 'bogus' }, { ...job('k4'), createdAt: 'x' }, { ...job('k5'), log: [{ at: 1, kind: 'change', text: 'ok' }, { at: 1, kind: 'weird', text: 'no' }, { kind: 'note' }] }];
    expect(cleanJobs({ jobs: [good, ...bad] }).map((j) => j.id)).toEqual(['k1', 'k5']);
    expect(cleanJobs({ jobs: [good] })).toEqual([good]);
    expect(cleanJobs({ jobs: bad.slice(-1) })[0].log).toEqual([{ at: 1, kind: 'change', text: 'ok' }]);
    for (const junk of [null, undefined, {}, 'x', [good], { jobs: 'x' }]) expect(cleanJobs(junk)).toEqual([]);
  });
});

describe('cleanJobs and the wheel', () => {
  it('keeps a known phase and an error text, and nothing else', () => {
    const w = (wheel: unknown) => cleanJobs({ jobs: [{ ...job('k1', { status: 'approved' }), wheel }] })[0].wheel;
    expect(w({ state: 'held' })).toEqual({ state: 'held' });
    expect(w({ state: 'taking', error: 'x' })).toEqual({ state: 'taking', error: 'x' });
    expect(w({ error: 'The wheel was handed back after 15 minutes without any input.' })).toEqual({ error: 'The wheel was handed back after 15 minutes without any input.' });
    for (const junk of [null, 5, 'held', {}, { state: 'driving' }, { state: 3, error: '' }]) expect(w(junk)).toBeUndefined();
    expect(cleanJobs({ jobs: [job('k2')] })[0]).not.toHaveProperty('wheel');
  });
});

describe('which job a session card shows', () => {
  it('only a waiting or approved job; a job that has ended never shows', () => {
    const waiting = job('k3', { status: 'waiting' });
    const done = job('k2', { status: 'done', endedAt: NOW - 1000, createdAt: NOW - 20 * 60_000 });
    expect(cardJob([done, waiting], 'S1')?.id).toBe('k3');
    expect(cardJob([done, job('k4', { status: 'approved' })], 'S1')?.id).toBe('k4');
    expect(cardJob([done], 'S1')).toBeNull();
    expect(cardJob([job('k5', { status: 'declined', endedAt: NOW - 1000 })], 'S1')).toBeNull();
    expect(cardJob([job('k6', { status: 'stopped', endedAt: NOW - 1000 })], 'S1')).toBeNull();
    expect(cardJob([waiting], 'OTHER')).toBeNull();
  });
});

describe('the words', () => {
  it('Working · Step N of M, Starting before a step is set, never past the last step', () => {
    expect(progressLine(job('k1', { status: 'approved', stepNow: 3 }))).toBe('Working · Step 3 of 4');
    expect(progressLine(job('k1', { status: 'approved' }))).toBe('Working · Starting');
    expect(progressLine(job('k1', { status: 'approved', stepNow: 9 }))).toBe('Working · Step 4 of 4');
  });

  it('changes and steps split the log; newest first sorts by when the job was asked for', () => {
    const j = job('k1', { log: [{ at: 1, kind: 'action', text: 'Clicked "Enable"' }, { at: 2, kind: 'change', text: 'Turned on Maps' }, { at: 3, kind: 'note', text: 'Keys are under Credentials' }] });
    expect(changesOf(j).map((l) => l.text)).toEqual(['Turned on Maps']);
    expect(stepsOf(j).map((l) => l.kind)).toEqual(['action', 'note']);
    expect(newestFirst([job('a', { createdAt: 1 }), job('b', { createdAt: 3 }), job('c', { createdAt: 2 })]).map((j2) => j2.id)).toEqual(['b', 'c', 'a']);
  });

  it('the jobs address', () => {
    expect(consoleJobsUrl()).toBe('/api/console/jobs');
    expect(consoleJobsUrl('/srv/www/shop')).toBe('/api/console/jobs?project=%2Fsrv%2Fwww%2Fshop');
  });

  it('the server\'s console_job broadcast reaches the windows through the store', () => {
    const before = useApp.getState().consoleVersion;
    useApp.getState().onMessage({ t: 'console_job', project: '/srv/www/shop', id: 'k1', status: 'approved' });
    expect(useApp.getState().consoleVersion).toBe(before + 1);
  });
});

describe("a waiting job as a row of Home's Needs you", () => {
  const sess = (extra: Partial<SessionView> = {}) => ({ id: 'S1', tmux: 'cw-shop-1', project: 'shop', cwd: '/srv/www/shop', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks', ...extra }) as SessionView;

  it('is kind console, says the site and the title, and counts from when it was asked', () => {
    const i = consoleItem(job('k3'));
    expect(i).toMatchObject({ key: 'console:k3', kind: 'console', text: 'Google Cloud Console: Turn on the Maps API', project: 'shop', projectPath: '/srv/www/shop', sessionId: 'S1', since: NOW - 60_000 });
    expect(KIND_LABEL.console).toBe('Console job');
    expect(sinceHow(i, NOW)).toMatch(/^The session asked for your approval at /);
    expect(projectName('/srv/www/shop/')).toBe('shop');
  });

  it("a click opens its session's Conversation window; with that session gone it opens nothing and says why", () => {
    const i = consoleItem(job('k3'));
    expect(targetOf(i, [sess()])).toEqual({ open: 'conversation', session: sess() });
    expect(targetOf(i, [sess({ status: 'done' })])).toEqual({ open: null, why: 'Its session is no longer running in CodeWorks.' });
    expect(targetOf(i, [])).toEqual({ open: null, why: 'Its session is no longer running in CodeWorks.' });
  });
});

describe('the card on screen (useCardShown, cardsSeen)', () => {
  it("keeps when each session's waiting card first showed; the same card keeps its time; the last window to hide it takes it away", async () => {
    const { useCardShown, cardsSeen, CARD_SEEN_MS } = await import('./consoleJobs');
    const { show, hide } = useCardShown.getState();
    show('S1', 'k3', 1000);
    show('S1', 'k3', 5000); // a second window showing it: still since 1000
    expect(useCardShown.getState().shown.S1).toEqual({ id: 'k3', since: 1000, n: 2 });
    expect(cardsSeen('S1', 1000 + CARD_SEEN_MS - 1)).toEqual([]);
    expect(cardsSeen('S1', 1000 + CARD_SEEN_MS)).toEqual(['k3']);
    expect(cardsSeen('S2', 1e12)).toEqual([]);
    hide('S1', 'k3'); // one window closed: the other still shows it
    expect(cardsSeen('S1', 1e12)).toEqual(['k3']);
    hide('S1', 'k9'); // not the card shown: nothing changes
    expect(cardsSeen('S1', 1e12)).toEqual(['k3']);
    hide('S1', 'k3');
    expect(useCardShown.getState().shown.S1).toBeUndefined();
    show('S1', 'k4', 9000); // another job: its own time starts
    expect(cardsSeen('S1', 9000 + CARD_SEEN_MS - 1)).toEqual([]);
    hide('S1', 'k4');
  });
});
