import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { bandWords } from './course';

// Skill lab: the student's panel and the teacher's inbox card.
// cd web && NODE_ENV=test npx vitest run src/features/course-kit
const hoisted = vi.hoisted(() => ({ calls: [] as Array<{ p: string; body?: unknown }>, held: null as string | null, partial: false }));
const COST = { parsed: true, alwaysOn: 80, qualifier: '~', line: 'About 80 tokens added to every session.', claudeVersion: null };
vi.mock('../../lib/api', () => ({
  api: async (p: string, o?: { body?: Record<string, unknown> }) => {
    hoisted.calls.push({ p, body: o?.body });
    if (p.startsWith('/api/course-kit/lab/status')) return { assignment: 'Write a skill', held: hoisted.held, skills: ['my-skill/SKILL.md'], cases: 2, problems: [], running: null, reports: [{ at: Date.UTC(2026, 10, 2), mode: 'quick', runs: 1, outcome: { ok: true, summary: { overallScore: 0.5, meanDelta: null, partial: false, claudeVersion: null, cases: [{ name: 'brief', score: 0.5, delta: null }] } } }] };
    if (p === '/api/course-kit/lab/estimate') return { mode: o!.body!.mode, skills: ['my-skill/SKILL.md'], cases: 2, plan: { runs: o!.body!.mode === 'quick' ? 1 : 3, ablation: 'x', agentRuns: o!.body!.mode === 'quick' ? 2 : 12 }, cost: COST, rough: 20, fat: false, maxCostUsd: 5, held: hoisted.held, problems: [] };
    if (p === '/api/course-kit/lab/mark/packets') return { packets: [{ id: '0123456789abcdef', label: 'one.zip', at: 1, bytes: 10, course: 'Intro', assignment: 'a', title: 'A', skills: ['s/SKILL.md'], problems: [], studentReport: null, marks: [{ at: 2, outcome: { ok: true, summary: { overallScore: 0.6, meanDelta: 0.2, partial: hoisted.partial, cases: [{ name: 'h1', score: 1, delta: 0.5 }, { name: 'h2', score: 0.2, delta: -0.1 }] } } }] }, { id: 'fedcba9876543210', label: 'bad.zip', at: 1, bytes: 10, course: 'Intro', assignment: 'a', title: 'A', skills: [], problems: ['skill-lab/skills/s/run.sh: only skills'], studentReport: null, marks: [] }], running: null, held: hoisted.held !== null };
    if (p.startsWith('/api/course-kit/lab/mark/cases')) return { cases: null };
    if (p === '/api/course-kit/lab/mark/sets') return { sets: [{ course: 'Intro', assignment: 'a', cases: 2 }, { course: 'Intro', assignment: 'b', cases: 3 }] };
    if (p === '/api/course-kit/lab/mark/estimate') return { plan: { agentRuns: 12 }, why: null };
    if (p === '/api/course-kit/lab/mark/run') return { running: true };
    return {};
  },
}));
const { SkillLabPanel } = await import('./SkillLabPanel');
const { MarkCard } = await import('./MarkCard');
beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { cleanup(); hoisted.calls = []; hoisted.held = null; hoisted.partial = false; });

describe('words', () => {
  it('says the band in cases, never a mark', () => {
    expect(bandWords([{ name: 'a', score: 1, delta: 0.5 }, { name: 'b', score: 0, delta: -0.1 }])).toBe('Beat the no-skill run on 1 of 2 cases (under the pass band of 2).');
    expect(bandWords([1, 2, 3, 4].map((n) => ({ name: String(n), score: 1, delta: n === 4 ? 0 : 0.2 })))).toContain('3 of 4 cases (in the pass band of 3)');
  });
});

describe('SkillLabPanel', () => {
  it('shows quick and full as different things, the count first, and sends the count that was shown', async () => {
    render(<SkillLabPanel project="/p" />);
    await screen.findByTestId('skill-lab');
    expect(screen.getByText(/A quick check has no no-skill run to compare with/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Estimate a quick check' }));
    await screen.findByTestId('lab-estimate');
    expect(screen.getByText(/does not show the skill beats no skill/)).toBeTruthy();
    expect(screen.getByText(/This would make 2 agent runs/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Estimate a full check' }));
    await waitFor(() => expect(screen.getByText(/This would make 12 agent runs/)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /Check my skill \(12 runs\)/ }));
    await waitFor(() => expect(hoisted.calls.some((c) => c.p === '/api/course-kit/lab/check')).toBe(true));
    expect(hoisted.calls.find((c) => c.p === '/api/course-kit/lab/check')!.body).toMatchObject({ mode: 'full', confirmRuns: 12 });
  });
  it('shows the hold in place of the Check button', async () => {
    hoisted.held = 'Behaviour tests are held.';
    render(<SkillLabPanel project="/p" />);
    await screen.findByTestId('skill-lab');
    fireEvent.click(screen.getByRole('button', { name: 'Estimate a quick check' }));
    await screen.findByTestId('lab-held');
    expect(screen.queryByRole('button', { name: /Check my skill \(/ })).toBeNull();
  });
});

describe('MarkCard', () => {
  it('gives a stopped (partial) run no band, as the server and the CSV do', async () => {
    hoisted.partial = true;
    render(<MarkCard />);
    await screen.findAllByTestId('packet');
    expect(screen.queryByText(/pass band/)).toBeNull();
    expect(screen.getByText(/Unfinished: no band/)).toBeTruthy();
  });
  it('lists packets with their band, marks a refused one as not run, and holds the Run button while held', async () => {
    hoisted.held = 'held';
    render(<MarkCard />);
    await screen.findAllByTestId('packet');
    expect(screen.getByText(/Beat the no-skill run on 1 of 2 cases \(under the pass band of 2\)/)).toBeTruthy();
    expect(screen.getByText(/It is not run/)).toBeTruthy();
    expect(screen.getByTestId('mark-held')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
    await screen.findByTestId('packet-open');
    expect((screen.getByRole('button', { name: 'Run held-back cases' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('marks against the teacher\'s pick, shows the packet\'s claim beside it, and needs the tick when they differ', async () => {
    render(<MarkCard />);
    await screen.findAllByTestId('packet');
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
    await screen.findByTestId('packet-open');
    expect(screen.getByTestId('packet-claim').textContent).toMatch(/course Intro · assignment a/);
    const runBtn = () => screen.getByRole('button', { name: 'Run held-back cases' }) as HTMLButtonElement;
    expect(runBtn().disabled).toBe(true); // nothing picked yet: the packet's claim is never used on its own
    await waitFor(() => expect(screen.getAllByRole('option').length).toBe(3));
    fireEvent.change(screen.getByLabelText('Mark against'), { target: { value: JSON.stringify(['Intro', 'b']) } });
    await screen.findByTestId('pick-differs');
    expect(runBtn().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Mark against my pick anyway'));
    await waitFor(() => expect(runBtn().disabled).toBe(false));
    fireEvent.click(runBtn());
    await waitFor(() => expect(hoisted.calls.some((c) => c.p === '/api/course-kit/lab/mark/run')).toBe(true));
    expect(hoisted.calls.find((c) => c.p === '/api/course-kit/lab/mark/run')!.body).toMatchObject({ packet: '0123456789abcdef', course: 'Intro', assignment: 'b', anyway: true, confirmRuns: 12 });
    fireEvent.change(screen.getByLabelText('Mark against'), { target: { value: JSON.stringify(['Intro', 'a']) } });
    await waitFor(() => expect(screen.queryByTestId('pick-differs')).toBeNull());
  });
});
