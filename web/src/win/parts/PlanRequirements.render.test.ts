import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement, useState } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { PlanChange, PlanState, ReqDraft, Requirement, RequirementFields } from './plan';

// The Plan window's Requirements tab, rendered directly with a fixture plan.
// The window around it (Plan.tsx) owns the notes, the Undo, the notices and the footer, and keeps the open form: here a stand-in
// host keeps the form, and the tab's calls are recorded. Plan.render.test.ts tests the tab inside the window.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/PlanRequirements.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';
// Fluent hides the rest of the page from screen readers while a dialog is open; role queries here look past aria-hidden (as FutureIdeas' tests).
configure({ defaultHidden: true });

const put = vi.hoisted(() => ({ calls: [] as Array<{ session: unknown; text: string }>, where: 'conversation' as 'conversation' | 'other-tab' | 'terminal', fail: '' }));
vi.mock('./messageBox', () => ({
  putInMessageBox: vi.fn(async (session: unknown, text: string) => { if (put.fail) throw new Error(put.fail); put.calls.push({ session, text }); return put.where; }),
}));
vi.mock('../views', async () => {
  const { createElement: h } = await import('react');
  return { RichText: ({ text }: { text: string }) => h('div', { 'data-testid': 'rich-text', 'data-text': text }, text) };
});

const { RequirementsTab } = await import('./PlanRequirements');
const { checkAllText, checkOneText, today } = await import('./planText');

const PROJECT = '/srv/www/test';
const REQS = `${PROJECT}/.codeworks/plan/requirements.md`;
const SESSION = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: PROJECT, status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const req = (id: string | null, title: string, over: Partial<Requirement> = {}): Requirement => ({
  key: `k-${title}`, id, title, status: null, checked: null, reason: '', features: [], details: '', missing: [], ...over,
});
const R1 = req('R1', 'New users can make an account', { status: 'met', checked: '2026-10-29', reason: 'The form posts to /signup (web/src/Signup.tsx).', features: ['Sign-up form'], details: 'Passwords are at least 8 characters.' });
const R2 = req('R2', 'Users can sign out', { status: 'not met', checked: '2026-10-29', reason: 'No sign-out button (web/src/App.tsx).', features: ['Sign-out button', 'Login'], missing: ['Sign-out button'] });
const R3 = req('R3', 'The site works offline', { status: 'unclear', checked: '2026-10-28', reason: 'No service worker found.' });
const R4 = req('R4', 'Pages load in under a second');
const R5 = req(null, 'Everything is spelled right');

const card = (title: string) => ({ key: `c-${title}`, title, note: '', by: null, added: null, kept: null, size: null, milestone: null, links: [], details: '', requirements: [] });
const idea = (title: string) => ({ key: `i-${title}`, title, note: '', by: null, added: null, kept: null, size: null, details: '' });
const notice = { loose: null, stray: null, other: [] };
const plan = (items: Requirement[], over: Partial<PlanState['requirements']> = {}, hash = 'h1', cards = ['Sign-up form', 'Login']): PlanState => ({
  project: PROJECT, hash,
  ideas: { path: `${PROJECT}/.codeworks/ideas.md`, exists: true, hash: 'i', mine: [idea('Dark mode')], suggested: [idea('Plan meter')], notice },
  board: { path: `${PROJECT}/.codeworks/plan/board.md`, exists: true, hash: 'b', milestones: [], planned: cards.map(card), building: [card('Search')], done: [card('Logo')], notice },
  requirements: { path: REQS, exists: true, hash: 'r', items, notice, ...over },
  links: {}, backup: null,
});

type Refusal = { ok: false; error: string; reason: string; warn: boolean; stale: boolean; fresh: PlanState | null };
let sent: PlanChange[];
let labels: Array<string | undefined>;
let said: Array<[string, string]>;
let answer: (c: PlanChange) => PlanState | null;
/** What a dialog's change answers when it is refused (null: it goes through as `answer` says). */
let refuse: Refusal | null;
let hostPlan: (p: PlanState) => void;
const change = vi.fn(async (c: PlanChange, label?: string) => { sent.push(c); labels.push(label); return answer(c); });
const tryChange = vi.fn(async (c: PlanChange) => {
  sent.push(c);
  if (refuse) { if (refuse.fresh) hostPlan(refuse.fresh); const r = refuse; refuse = null; return r; }
  const state = answer(c);
  return state ? { ok: true as const, state } : { ok: false as const, error: 'That was refused.', reason: 'refused', warn: true, stale: false, fresh: null };
});
const say = (intent: string, text: string) => { said.push([intent, text]); };
const base = plan([R1, R2, R3, R4, R5]);
let typedLog: RequirementFields[];
let drafts: Array<ReqDraft | null>;
function Host({ p, filter, first }: { p: PlanState; filter: string; first: ReqDraft | null }) {
  const [cur, setCur] = useState(p);
  const [draft, setDraft] = useState<ReqDraft | null>(first);
  hostPlan = setCur;
  return createElement(RequirementsTab, {
    session: SESSION, plan: cur, change, tryChange, say, filter, draft, setDraft: (d) => { drafts.push(d); setDraft(d); }, typed: (f) => { typedLog.push(f); },
  });
}
const view = (p: PlanState = base, filter = '', first: ReqDraft | null = null) =>
  render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Host, { p, filter, first })));
const rows = () => screen.queryAllByTestId('req');
const row = (title: string) => rows().find((r) => r.dataset.title === title)!;
const button = (name: string | RegExp, inside: HTMLElement = document.body) => within(inside).getByRole('button', { name }) as HTMLButtonElement;
const dialog = (name: string) => screen.getByRole('dialog', { name });
const open = (title: string) => fireEvent.click(within(row(title)).getByTestId('req-toggle'));

beforeEach(() => {
  sent = []; labels = []; said = []; typedLog = []; drafts = [];
  answer = () => base;
  refuse = null;
  change.mockClear();
  tryChange.mockClear();
  put.calls.length = 0;
  put.where = 'conversation';
  put.fail = '';
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Requirements tab', () => {
  it('the numbered list: places for unnumbered ones, a status badge with words, the checked date and reason, feature chips (a missing one struck through)', () => {
    view();
    expect(rows().map((r) => r.dataset.title)).toEqual([R1.title, R2.title, R3.title, R4.title, R5.title]);
    expect(rows().map((r) => within(r).getByTestId('req-label').textContent)).toEqual(['R1.', 'R2.', 'R3.', 'R4.', '#5.']);
    expect(rows().map((r) => within(r).getByTestId('req-status').textContent)).toEqual(['Met', 'Not met', 'Unclear', 'Not checked yet', 'Not checked yet']);
    expect(rows().map((r) => r.dataset.status)).toEqual(['met', 'not met', 'unclear', '', '']);
    expect(within(row(R1.title)).getByTestId('req-checked').textContent).toBe('Checked 2026-10-29 · The form posts to /signup (web/src/Signup.tsx).');
    expect(within(row(R4.title)).queryByTestId('req-checked')).toBeNull();
    const chips = within(row(R2.title)).getByTestId('req-features');
    expect(chips.textContent).toBe('Sign-out button (not on the board)Login');
    expect(chips.querySelectorAll('[data-missing="true"]')).toHaveLength(1);
    expect(chips.querySelector('[data-missing="true"]')!.textContent).toContain('Sign-out button');
    expect(within(row(R1.title)).getByTestId('req-features').querySelector('[data-missing]')).toBeNull();
  });

  it('shows no footer, notes or notices of its own: the window around it shows each once', () => {
    view(plan([R1], { notice: { loose: { lines: 2, where: 'under Requirements', first: '- be fast' }, stray: { line: 14, kind: 'code', text: '```', count: 1, where: 'in R1' }, other: ['Notes'] } }));
    for (const id of ['req-path', 'req-message', 'req-undo', 'req-stray', 'req-other', 'req-loose']) expect(screen.queryByTestId(id)).toBeNull();
    expect(rows()).toHaveLength(1);
  });

  it('the summary line counts each status', () => {
    view();
    expect(screen.getByTestId('req-summary').textContent).toBe('1 met · 1 not met · 1 unclear · 2 not checked');
  });

  it('details fold open on a click, with Edit and Remove inside', () => {
    view();
    expect(screen.queryAllByTestId('req-details')).toHaveLength(0);
    open(R1.title);
    expect(within(row(R1.title)).getByTestId('rich-text').textContent).toBe('Passwords are at least 8 characters.');
    expect(within(row(R1.title)).getByTestId('req-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(within(row(R1.title)).getAllByRole('button').map((b) => b.textContent || b.getAttribute('aria-label'))).toEqual([
      expect.stringContaining('New users can make an account'), 'Check this one', 'Move up', 'Move down', 'Edit', 'Remove',
    ]);
    open(R4.title);
    expect(within(row(R4.title)).getByText('No details.')).toBeTruthy();
    open(R1.title);
    expect(within(row(R1.title)).queryByTestId('req-details')).toBeNull();
  });

  it('the filter shows only requirements whose title or details have the text, in any case', () => {
    const { unmount } = view(base, 'ACCOUNT');
    expect(rows().map((r) => r.dataset.title)).toEqual([R1.title]);
    expect(screen.getByTestId('req-filtered').textContent).toBe('Showing 1 of 5 requirements.');
    unmount();
    view(base, ' 8 characters ');
    expect(rows().map((r) => r.dataset.title)).toEqual([R1.title]); // matched in its details
    cleanup();
    view(base, 'zzz');
    expect(rows()).toHaveLength(0);
    expect(screen.getByTestId('req-nomatch').textContent).toBe('No requirement has "zzz" in its title or details.');
    expect(screen.queryByTestId('req-empty')).toBeNull();
  });

  it('while the filter hides some requirements the move arrows are off, and say why (a move could swap with one that is hidden)', () => {
    view(base, 'e'); // every title has an e: a filter that hides nothing is still a filter, so no arrow is trusted
    const r = row(R3.title);
    expect(within(r).getAllByRole('button', { name: /Clear the search first/ })).toHaveLength(2);
    expect(r.querySelector<HTMLButtonElement>('button[data-move="up"]')!.disabled).toBe(true);
    expect(r.querySelector<HTMLButtonElement>('button[data-move="down"]')!.disabled).toBe(true);
    cleanup();
    view(base, '');
    expect(row(R3.title).querySelector<HTMLButtonElement>('button[data-move="up"]')!.disabled).toBe(false);
  });

  it('with no requirements: what a requirement is, an example, and Add requirement', () => {
    view(plan([], { exists: false, hash: null }));
    const empty = screen.getByTestId('req-empty');
    expect(empty.textContent).toContain('No requirements yet');
    expect(empty.textContent).toContain('A requirement is something the finished project must do, written so you can tell if it is done.');
    expect(empty.textContent).toContain('A new user can make an account with an email and a password.');
    expect(button('Add requirement', empty)).toBeTruthy();
    expect(screen.getByTestId('req-summary').textContent).toBe('No requirements yet');
    expect(button('Check the work').disabled).toBe(true);
  });

  it('only loose text and no requirements: never "No requirements yet" over a file that has text', () => {
    view(plan([], { notice: { loose: { lines: 1, where: '', first: 'be fast' }, stray: null, other: [] } }));
    expect(screen.getByTestId('req-loose-only').textContent).toContain('No requirements the window can show');
    expect(screen.getByTestId('req-loose-only').textContent).toContain('the note at the bottom of the window says where');
    expect(screen.queryByTestId('req-empty')).toBeNull();
  });

  it('Add requirement: title, details and the ticked features go to req.add; no title, no Add; the text is reported as it is typed', async () => {
    view();
    fireEvent.click(button('Add requirement', screen.getByTestId('plan-requirements')));
    const d = dialog('Add requirement');
    expect(button('Add', d).disabled).toBe(true);
    expect(within(d).queryByTestId('req-clears')).toBeNull();
    // The choices: the board's cards by column, then the ideas, each by title.
    expect(within(d).getByTestId('req-picks').textContent).toBe('PlannedSign-up formLoginBuildingSearchDoneLogoIdeasDark modePlan meter');
    fireEvent.change(within(d).getByRole('textbox', { name: 'Requirement title' }), { target: { value: '  Users can reset a password  ' } });
    fireEvent.change(within(d).getByRole('textbox', { name: 'Requirement details' }), { target: { value: 'By email.\nThe link works once.' } });
    fireEvent.click(within(d).getByRole('checkbox', { name: 'Login' }));
    fireEvent.click(within(d).getByRole('checkbox', { name: 'Dark mode' }));
    fireEvent.click(within(d).getByRole('checkbox', { name: 'Login' })); // ticked, then unticked
    fireEvent.click(within(d).getByRole('checkbox', { name: 'Search' }));
    expect(typedLog.at(-1)).toEqual({ title: '  Users can reset a password  ', details: 'By email.\nThe link works once.', features: ['Dark mode', 'Search'] });
    fireEvent.click(button('Add', d));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent).toEqual([{ op: 'req.add', fields: { title: 'Users can reset a password', details: 'By email.\nThe link works once.', features: ['Dark mode', 'Search'] } }]);
    expect(drafts.at(-1)).toBeNull();
  });

  it('a kept form is shown as it was typed; a change that was refused keeps the dialog open with the reason and his text', async () => {
    answer = () => null;
    view(base, '', { mode: 'add', fields: { title: 'Keep this text', details: 'and this', features: ['Login'] } });
    const d = dialog('Add requirement');
    expect((within(d).getByRole('textbox', { name: 'Requirement title' }) as HTMLInputElement).value).toBe('Keep this text');
    expect((within(d).getByRole('checkbox', { name: 'Login' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(button('Add', d));
    expect((await within(d).findByTestId('req-error')).textContent).toBe('That was refused.');
    expect((within(d).getByRole('textbox', { name: 'Requirement title' }) as HTMLInputElement).value).toBe('Keep this text');
    expect(sent).toHaveLength(1);
  });

  it('Escape or a click outside the form asks before throwing away what was typed; Cancel does not ask', async () => {
    view();
    fireEvent.click(button('Add requirement', screen.getByTestId('plan-requirements')));
    let d = dialog('Add requirement');
    fireEvent.keyDown(d, { key: 'Escape' }); // nothing typed: closes
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(button('Add requirement', screen.getByTestId('plan-requirements')));
    d = dialog('Add requirement');
    fireEvent.change(within(d).getByRole('textbox', { name: 'Requirement title' }), { target: { value: 'Half a thought' } });
    fireEvent.keyDown(d, { key: 'Escape' });
    const ask = await within(d).findByTestId('plan-discard');
    expect(ask.textContent).toContain('Throw away what you typed?');
    fireEvent.click(within(ask).getByTestId('plan-discard-no'));
    expect(screen.queryByTestId('plan-discard')).toBeNull();
    expect((within(d).getByRole('textbox', { name: 'Requirement title' }) as HTMLInputElement).value).toBe('Half a thought');
    fireEvent.keyDown(d, { key: 'Escape' });
    fireEvent.click(within(await within(d).findByTestId('plan-discard')).getByTestId('plan-discard-yes'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(drafts.at(-1)).toBeNull();
  });

  it('Edit: the fields start as the requirement; editing the words warns that the check will be cleared; only the links changed does not', async () => {
    const NOTE = 'Its status line was taken off: it was checked against the old words. Ask Claude to check it again.';
    answer = () => ({ ...base, note: NOTE });
    view();
    open(R1.title);
    fireEvent.click(button('Edit', row(R1.title)));
    const d = dialog('Edit requirement');
    const title = within(d).getByRole('textbox', { name: 'Requirement title' }) as HTMLInputElement;
    expect(title.value).toBe(R1.title);
    expect((within(d).getByRole('textbox', { name: 'Requirement details' }) as HTMLTextAreaElement).value).toBe(R1.details);
    expect((within(d).getByRole('checkbox', { name: 'Sign-up form' }) as HTMLInputElement).checked).toBe(true);
    expect(within(d).queryByTestId('req-clears')).toBeNull();
    // Only the links: the check stays, no warning.
    fireEvent.click(within(d).getByRole('checkbox', { name: 'Login' }));
    expect(within(d).queryByTestId('req-clears')).toBeNull();
    // The words: the warning shows.
    fireEvent.change(title, { target: { value: 'New users can sign up' } });
    expect(within(d).getByTestId('req-clears').textContent).toContain("Claude's check of it will be cleared, since it was checked against the old words.");
    fireEvent.click(button('Save', d));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent).toEqual([{ op: 'req.edit', at: { index: 0, key: R1.key }, fields: { title: 'New users can sign up', details: R1.details, features: ['Sign-up form', 'Login'] } }]);
    // The server's note says the check was cleared; the tab doesn't word it a second time.
    expect(said.at(-1)).toEqual(['warning', `Saved. ${NOTE}`]);
  });

  it('Edit of one that was never checked has no warning; one whose feature link is not on the board offers it struck through to untick', async () => {
    view();
    open(R4.title);
    fireEvent.click(button('Edit', row(R4.title)));
    fireEvent.change(within(dialog('Edit requirement')).getByRole('textbox', { name: 'Requirement title' }), { target: { value: 'Pages load fast' } });
    expect(within(dialog('Edit requirement')).queryByTestId('req-clears')).toBeNull();
    fireEvent.click(button('Cancel', dialog('Edit requirement')));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    open(R2.title);
    fireEvent.click(button('Edit', row(R2.title)));
    const d = dialog('Edit requirement');
    const gone = within(d).getByRole('checkbox', { name: 'Sign-out button (not on the board)' }) as HTMLInputElement;
    expect(gone.checked).toBe(true);
    fireEvent.click(gone);
    fireEvent.click(button('Save', d));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ op: 'req.edit', at: { index: 1, key: R2.key }, fields: { title: R2.title, details: '', features: ['Login'] } });
  });

  it('a feature that differs from a card only in case or spacing is that card (ticked), not one that is "not on the board any more"', () => {
    const r = req('R7', 'Case', { features: ['sign-up  FORM'] });
    view(plan([r]), '', { mode: 'edit', at: { index: 0, key: r.key }, orig: { key: r.key, id: 'R7', title: r.title, details: '', features: r.features, checked: false }, fields: { title: r.title, details: '', features: r.features } });
    const d = dialog('Edit requirement');
    expect((within(d).getByRole('checkbox', { name: 'Sign-up form' }) as HTMLInputElement).checked).toBe(true);
    expect(within(d).queryByText(/Not on the board any more/)).toBeNull();
    // Unticking takes the link off whatever its spelling.
    fireEvent.click(within(d).getByRole('checkbox', { name: 'Sign-up form' }));
    expect(typedLog.at(-1)!.features).toEqual([]);
  });

  describe('editing while Claude checks it', () => {
    // Claude's status line is part of a requirement's key: a check changes the key, so the edit's aim is stale.
    const R3checked = req('R3', 'The site works offline', { key: 'k-new', status: 'met', checked: '2026-10-30', reason: 'Service worker in web/sw.ts.' });
    const moved = plan([R3checked, R1, R2, R4, R5], {}, 'h9');
    const edit = () => {
      view();
      open(R3.title);
      fireEvent.click(button('Edit', row(R3.title)));
      const d = dialog('Edit requirement');
      fireEvent.change(within(d).getByRole('textbox', { name: 'Requirement details' }), { target: { value: 'My new details' } });
      return d;
    };

    it('aims the edit at the same requirement (found by its number), keeps the text, and Save then goes through', async () => {
      refuse = { ok: false, error: 'stale', reason: 'stale', warn: true, stale: true, fresh: moved };
      const d = edit();
      fireEvent.click(button('Save', d));
      const clash = await within(d).findByTestId('req-clash');
      expect(clash.textContent).toContain('This requirement changed or moved on disk while you were editing it');
      expect(within(d).queryByTestId('req-error')).toBeNull();
      expect((within(d).getByRole('textbox', { name: 'Requirement details' }) as HTMLTextAreaElement).value).toBe('My new details');
      expect(drafts.at(-1)).toMatchObject({ mode: 'edit', at: { index: 0, key: 'k-new' }, fields: { details: 'My new details' }, clash: { title: R3.title } });
      fireEvent.click(button('Load theirs', clash)); // what Claude's check wrote is in the file; his words are replaced
      expect((within(d).getByRole('textbox', { name: 'Requirement details' }) as HTMLTextAreaElement).value).toBe('');
      fireEvent.change(within(d).getByRole('textbox', { name: 'Requirement details' }), { target: { value: 'My new details' } });
      fireEvent.click(button('Save', d));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(sent.at(-1)).toEqual({ op: 'req.edit', at: { index: 0, key: 'k-new' }, fields: { title: R3.title, details: 'My new details', features: [] } });
    });

    it('a requirement that is gone offers the text as a new one (Add as new requirement)', async () => {
      refuse = { ok: false, error: 'stale', reason: 'stale', warn: true, stale: true, fresh: plan([R1, R2, R4, R5], {}, 'h9') };
      const d = edit();
      fireEvent.click(button('Save', d));
      const clash = await within(d).findByTestId('req-clash');
      expect(clash.textContent).toContain('was removed, renamed or copied on disk');
      expect(button('Add as new requirement', d)).toBeTruthy();
      expect((within(d).getByRole('textbox', { name: 'Requirement details' }) as HTMLTextAreaElement).value).toBe('My new details');
      fireEvent.click(button('Add as new requirement', d));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(sent.at(-1)).toEqual({ op: 'req.add', fields: { title: R3.title, details: 'My new details', features: [] } });
    });

    it('a requirement whose key is no longer there when Save is pressed is found again without asking the server', async () => {
      const d = edit();
      hostPlan(moved);
      await waitFor(() => expect(row(R3.title).dataset.status).toBe('met'));
      fireEvent.click(button('Save', d));
      await within(d).findByTestId('req-clash');
      expect(sent).toHaveLength(0);
    });
  });

  it('Remove asks first and sends req.remove with what its Undo note says (the window shows the Undo)', async () => {
    view();
    open(R2.title);
    fireEvent.click(button('Remove', row(R2.title)));
    fireEvent.click(button('Remove', dialog('Remove requirement')));
    await waitFor(() => expect(sent).toEqual([{ op: 'req.remove', at: { index: 1, key: R2.key } }]));
    expect(labels).toEqual(['Removed R2. "Users can sign out".']);
    expect(screen.queryByTestId('req-undo')).toBeNull();
  });

  it('Move up and Move down send req.move aimed at the requirement; the first cannot go up, the last cannot go down', async () => {
    view();
    expect(button('Move up', row(R1.title)).disabled).toBe(true);
    expect(button('Move down', row(R5.title)).disabled).toBe(true);
    fireEvent.click(button('Move down', row(R2.title)));
    await waitFor(() => expect(sent).toHaveLength(1));
    fireEvent.click(button('Move up', row(R3.title)));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent).toEqual([
      { op: 'req.move', at: { index: 1, key: R2.key }, dir: 'down' },
      { op: 'req.move', at: { index: 2, key: R3.key }, dir: 'up' },
    ]);
  });

  it('Check the work puts the check-everything message in the message box (unsent), naming the file by its full path, and says where it went', async () => {
    view();
    fireEvent.click(button('Check the work'));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0]).toEqual({ session: SESSION, text: checkAllText(today(), REQS) });
    expect(put.calls[0].text).toContain(`checked ${today()} ·`);
    expect(put.calls[0].text).toContain(`in ${REQS}.`);
    expect(said.at(-1)![1]).toContain('The check request is in your message box (Conversation window). Read it, then press Send.');
    expect(said.at(-1)![1]).toContain(`Claude writes each result under its requirement in ${REQS}`);
    // The other places it can go.
    put.where = 'other-tab';
    fireEvent.click(button('Check the work'));
    await waitFor(() => expect(said.at(-1)![1]).toContain("in this session's message box, in its Conversation window"));
    put.where = 'terminal';
    fireEvent.click(button('Check the work'));
    await waitFor(() => expect(said.at(-1)![1]).toContain("typed into Claude's input line in the terminal (not sent)"));
    put.fail = 'This session is not running in CodeWorks.';
    fireEvent.click(button('Check the work'));
    await waitFor(() => expect(said.at(-1)).toEqual(['error', 'This session is not running in CodeWorks.']));
  });

  it('Check this one puts the message for that requirement in the message box (an unnumbered one by its title)', async () => {
    view();
    fireEvent.click(button('Check this one', row(R3.title)));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].text).toBe(checkOneText(R3, today(), REQS));
    expect(put.calls[0].text.split('\n')[0]).toBe(`Please check the work against this requirement in ${REQS}: R3. The site works offline`);
    expect(said.at(-1)![1]).toContain('The request to check R3 is in your message box');
    fireEvent.click(button('Check this one', row(R5.title)));
    await waitFor(() => expect(put.calls).toHaveLength(2));
    expect(put.calls[1].text.split('\n')[0]).toBe(`Please check the work against this requirement in ${REQS}: Everything is spelled right`);
    // Neither message has the word go in it: the owner adds his own.
    for (const c of put.calls) expect(c.text).not.toMatch(/\bgo\b/i);
  });

  it('no button ever sends a status: only add, edit, remove and move changes go to the server', async () => {
    view();
    fireEvent.click(button('Check the work'));
    fireEvent.click(button('Check this one', row(R1.title)));
    open(R1.title);
    fireEvent.click(button('Edit', row(R1.title)));
    fireEvent.click(button('Save', dialog('Edit requirement')));
    await waitFor(() => expect(sent).toHaveLength(1));
    fireEvent.click(button('Move down', row(R1.title)));
    await waitFor(() => expect(sent).toHaveLength(2));
    for (const c of sent) {
      expect(['req.add', 'req.edit', 'req.remove', 'req.move']).toContain(c.op);
      expect(JSON.stringify(c)).not.toMatch(/status|checked|reason/);
    }
  });
});
