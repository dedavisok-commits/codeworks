import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

// The Score card: estimate first, the author's say-so, then Score; Freeze asks again when the score fell.
// cd web && NODE_ENV=test npx vitest run src/features/course-kit
const hoisted = vi.hoisted(() => ({ calls: [] as Array<{ p: string; body?: unknown }>, freezeFails: true, meanDelta: 0.2 }));
const EST = { commit: 'c'.repeat(40), assignment: 'hello', title: 'Hello', skillFiles: 1, cases: 1, plan: { cases: 1, runs: 3, agentRuns: 6, judgeCalls: 0 }, cost: { parsed: true, alwaysOn: 120, qualifier: '~', line: 'About 120 tokens added to every session.', claudeVersion: '2.1.321' }, rough: 30, fat: true, maxCostUsd: 5, held: null as string | null, previous: null };
vi.mock('../../lib/api', () => ({
  api: async (p: string, o?: { body?: Record<string, unknown> }) => {
    hoisted.calls.push({ p, body: o?.body });
    if (p === '/api/course-kit/skills/estimate') return EST;
    if (p.startsWith('/api/course-kit/skills/status')) return { running: null, last: { at: 1, commit: 'c'.repeat(40), outcome: { ok: true, summary: { overallScore: 0.5, meanDelta: hoisted.meanDelta, casesPassed: 1, casesTotal: 1, partial: false, claudeVersion: '2.1.321', costUsd: 0.4, cases: [{ name: 'spec-case', score: 0.5, delta: 0.2 }] } } }, freezes: [] };
    if (p === '/api/course-kit/skills/freeze') {
      if (hoisted.freezeFails && !o?.body?.override) throw new Error('Not frozen: the score fell from 90% to 50%.');
      return { frozen: true, commit: 'c'.repeat(40), overridden: !!o?.body?.override };
    }
    return {};
  },
}));
const { SkillScoreCard } = await import('./SkillScoreCard');
beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { EST.held = null; cleanup(); hoisted.calls = []; hoisted.freezeFails = true; hoisted.meanDelta = 0.2; });

describe('SkillScoreCard', () => {
  it('shows the count and the warning first, scores only after the author ticks it is theirs, and asks again to freeze a dropped score', async () => {
    render(<SkillScoreCard />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Course address or folder' }), { target: { value: '/x/course' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Assignment folder name' }), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Estimate' }));
    await screen.findByTestId('skill-estimate');
    expect(screen.getByText(/This would make 6 agent runs/)).toBeTruthy();
    expect(screen.getByText(/Shorten their descriptions/)).toBeTruthy();
    const score = screen.getByRole('button', { name: /Score \(6 runs\)/ }) as HTMLButtonElement;
    expect(score.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /I wrote these skills/ }));
    await waitFor(() => expect((screen.getByRole('button', { name: /Score \(6 runs\)/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /Score \(6 runs\)/ }));
    await waitFor(() => expect(hoisted.calls.some((c) => c.p === '/api/course-kit/skills/score')).toBe(true));
    expect(hoisted.calls.find((c) => c.p === '/api/course-kit/skills/score')!.body).toMatchObject({ confirmRuns: 6, iWroteThese: true });
    await screen.findByTestId('skill-result');
    fireEvent.click(screen.getByRole('button', { name: 'Freeze this version' }));
    const anyway = await screen.findByRole('button', { name: /Freeze anyway/ });
    fireEvent.click(anyway);
    await screen.findByText(/Give your students this version id/);
  });

  it('says worse, not "-12 points better", when the skills scored below no skill', async () => {
    hoisted.meanDelta = -0.12;
    render(<SkillScoreCard />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Course address or folder' }), { target: { value: '/x/course' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Assignment folder name' }), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Estimate' }));
    const r = await screen.findByTestId('skill-result');
    expect(r.textContent).toContain('12 points worse than without');
    expect(r.textContent).not.toMatch(/better/);
  });

  it('shows the hold in place of Score', async () => {
    EST.held = 'Behaviour tests are held: waiting on a decision.';
    render(<SkillScoreCard />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Course address or folder' }), { target: { value: '/x/course' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Assignment folder name' }), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Estimate' }));
    await screen.findByTestId('skill-held');
    expect(screen.queryByRole('button', { name: /Score \(6 runs\)/ })).toBeNull();
    expect(screen.getByText(/This would make 6 agent runs/)).toBeTruthy();
  });
});
