import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/Approval.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// What each session's terminal shows, by tmux name; every request is recorded.
const term: Record<string, string> = {};
const calls: Array<{ path: string; body?: unknown }> = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => {
      calls.push({ path: p, ...opts });
      const m = /^\/api\/sessions\/([^/]+)\/screen$/.exec(p);
      return m ? { text: term[decodeURIComponent(m[1])] ?? '' } : { ok: true };
    }),
  };
});

const { default: Approval } = await import('./Approval');
const { default: PromptButtons } = await import('../../panels/NeedsYou/PromptButtons');
const { allowChoice, answerShown, shownPrompts } = await import('../../lib/answer');
const { parsePrompt } = await import('./options');

// Claude Code 2.1.296's folder-trust question (see options.trust.test.ts): no numbers, ❯ starts on "No, exit".
const TRUST = [
  '', '─'.repeat(100), ' Accessing workspace:', '', ' /home/owner/x', '',
  ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source',
  " project, or work from your team). If not, take a moment to review what's in this folder first.", '',
  " Claude Code'll be able to read, edit, and execute files here.", '', ' Security guide', '',
  ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel', '',
].join('\n');
// The same question after Down was pressed in the Terminal window.
const TRUST_ON_YES = TRUST.replace(' ❯ No, exit\n   Yes, I trust this folder', '   No, exit\n ❯ Yes, I trust this folder');
const PERMISSION = ` Bash command\n   rm -rf build\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and always allow access to /srv/www/test from this project\n   3. No\n Esc to cancel · Tab to amend\n`;
const SIG = parsePrompt(TRUST).signature;
// The same question at two widths: as Claude Code first draws it in the 200-column pane a session starts in, and after
// the worksheet's Terminal window has taken the session to its own width (about 137 columns at 5120×1440 in 4×2).
const trustWrapped = (para: string[]) => [
  '', '─'.repeat(200), ' Accessing workspace:', '', ' /home/owner/x', '', ...para.map((l) => ` ${l}`), '',
  " Claude Code'll be able to read, edit, and execute files here.", '', ' Security guide', '',
  ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel', '',
].join('\n');
const TRUST_200 = trustWrapped([
  "Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this",
  'folder first.',
]);
const TRUST_137 = trustWrapped([
  'Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from',
  "your team). If not, take a moment to review what's in this folder first.",
]);

const sessionOf = (tmux: string, kind = 'trust') => ({
  id: tmux, tmux, project: '~', cwd: '/home/owner/x', status: 'needs_input', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks',
  needs: { kind, message: 'Claude Code asks whether to trust this folder before it starts. Answer in the Conversation window.', at: 1 },
}) as unknown as SessionView;
const wrap = (...els: Array<ReturnType<typeof createElement>>) => createElement(FluentProvider, { theme: webLightTheme }, ...els);
const sent = (tmux: string) => calls.filter((c) => c.path === `/api/sessions/${tmux}/keys`).map((c) => c.body);
const choices = (within?: HTMLElement) => (within ? Array.from(within.querySelectorAll<HTMLButtonElement>('[data-testid="approval-choice"]')) : screen.getAllByTestId('approval-choice') as HTMLButtonElement[]);

beforeEach(() => { calls.length = 0; for (const k of Object.keys(term)) delete term[k]; });
afterEach(() => { cleanup(); shownPrompts.clear(); });

describe.skipIf(!reactDevBuild)('Approval card: a question that can\'t be turned into buttons', () => {
  it('shows what the terminal shows and a Cancel button, and never sends him to the Terminal window', async () => {
    term['cw-home-1'] = ['Claude has an odd question', '  pick a colour by name', '  then press some key'].join('\n');
    render(wrap(createElement(Approval, { session: sessionOf('cw-home-1') })));
    expect((await screen.findByTestId('approval-screen')).textContent).toContain('pick a colour by name');
    expect(screen.queryByText(/Answer it in the Terminal window/)).toBeNull();
    calls.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the question' }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/keys'))).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/keys'))!.body).toEqual({ keys: ['Escape'], expect: '' });
  });
});

describe.skipIf(!reactDevBuild)('Approval card: Claude Code\'s folder-trust question', () => {
  it('shows both rows as buttons in screen order, "Yes" as the main one, "No, exit" in red, and no Cancel', async () => {
    term['cw-home-1'] = TRUST; term['cw-test-1'] = PERMISSION;
    render(wrap(createElement(Approval, { session: sessionOf('cw-home-1'), key: 'a' }), createElement(Approval, { session: sessionOf('cw-test-1', 'permission_request'), key: 'b' })));
    await waitFor(() => expect(choices()).toHaveLength(5));
    const [trustCard, numberedCard] = screen.getAllByTestId('approval');
    expect(trustCard.textContent).toContain('Do you trust this folder?');
    expect(trustCard.textContent).toContain('Accessing workspace:\n/home/owner/x');
    const [no, yes] = choices(trustCard);
    expect([no.dataset.label, yes.dataset.label]).toEqual(['No, exit', 'Yes, I trust this folder']);
    expect([no.textContent, yes.textContent]).toEqual(['No, exit', 'Yes, I trust this folder']);
    expect(no.getAttribute('style')).toContain('colorPaletteRedForeground1');
    expect(yes.getAttribute('style')).not.toContain('colorPaletteRedForeground1');
    // "Yes, I trust this folder" is drawn like option 1 of a permission prompt (the main button); "No, exit" is not.
    const [one, two] = choices(numberedCard);
    expect(yes.className).toBe(one.className);
    expect(no.className).toBe(two.className);
    expect(yes.className).not.toBe(no.className);
    // Esc there does what "No" does (No, exit closes Claude), so the trust card has no Cancel; the permission prompt keeps its own.
    expect(trustCard.textContent).not.toContain('Cancel');
    expect(numberedCard.textContent).toContain('Cancel');
  });

  it('"Yes" re-reads the screen, then presses Down and Enter with the signature the server checks', async () => {
    term['cw-home-1'] = TRUST;
    render(wrap(createElement(Approval, { session: sessionOf('cw-home-1') })));
    await waitFor(() => expect(choices()).toHaveLength(2));
    calls.length = 0;
    fireEvent.click(choices()[1]);
    await waitFor(() => expect(sent('cw-home-1')).toHaveLength(1));
    expect(calls.map((c) => c.path)).toEqual(['/api/sessions/cw-home-1/screen', '/api/sessions/cw-home-1/keys']);
    expect(sent('cw-home-1')[0]).toEqual({ keys: ['Down', 'Enter'], expect: SIG });
  });

  it('the arrows start from where ❯ is when the button is pressed (the list wraps round, so a stale Down would pick "No, exit")', async () => {
    term['cw-home-1'] = TRUST;
    render(wrap(createElement(Approval, { session: sessionOf('cw-home-1') })));
    await waitFor(() => expect(choices()).toHaveLength(2));
    term['cw-home-1'] = TRUST_ON_YES; // The owner pressed Down in the Terminal window; the card still shows the same question
    const [no, yes] = choices();
    fireEvent.click(yes);
    await waitFor(() => expect(sent('cw-home-1')).toHaveLength(1));
    expect(sent('cw-home-1')[0]).toEqual({ keys: ['Enter'], expect: SIG });
    await waitFor(() => expect(no.disabled).toBe(false));
    fireEvent.click(no);
    await waitFor(() => expect(sent('cw-home-1')).toHaveLength(2));
    expect(sent('cw-home-1')[1]).toEqual({ keys: ['Up', 'Enter'], expect: SIG });
  });

  it('sends nothing when the question changed before the click, and says so', async () => {
    term['cw-home-1'] = TRUST;
    render(wrap(createElement(Approval, { session: sessionOf('cw-home-1') })));
    await waitFor(() => expect(choices()).toHaveLength(2));
    term['cw-home-1'] = '╭───────────────────────────╮\n│ ✻ Welcome to Claude Code! │\n╰───────────────────────────╯\n\n❯ \n';
    fireEvent.click(choices()[1]);
    await screen.findByText('The question changed. Look again before answering.');
    expect(sent('cw-home-1')).toEqual([]);
  });

  it('the same question re-wrapped at another width still answers: a Terminal window that resizes the session is no new question', async () => {
    term['cw-home-1'] = TRUST_200;
    render(wrap(createElement(Approval, { session: sessionOf('cw-home-1') })));
    await waitFor(() => expect(choices()).toHaveLength(2));
    term['cw-home-1'] = TRUST_137; // resized after the card's last read, before the click
    fireEvent.click(choices()[0]);
    await waitFor(() => expect(sent('cw-home-1')).toHaveLength(1));
    expect(sent('cw-home-1')[0]).toEqual({ keys: ['Enter'], expect: parsePrompt(TRUST_200).signature });
    expect(screen.queryByText('The question changed. Look again before answering.')).toBeNull();
  });

  it('a numbered prompt still presses its number', async () => {
    term['cw-test-1'] = PERMISSION;
    render(wrap(createElement(Approval, { session: sessionOf('cw-test-1', 'permission_request') })));
    await waitFor(() => expect(choices()).toHaveLength(3));
    expect(choices().map((b) => b.dataset.label)).toEqual(['Yes', 'Yes, and always allow access to /srv/www/test from this project', 'No']);
    fireEvent.click(choices()[1]);
    await waitFor(() => expect(sent('cw-test-1')).toEqual([{ keys: ['2'], expect: parsePrompt(PERMISSION).signature }]));
  });

  it('the ribbon\'s Allow answers the trust question with "Yes, I trust this folder", and otherwise only a "Yes" option 1', async () => {
    term['cw-home-1'] = TRUST;
    render(wrap(createElement(Approval, { session: sessionOf('cw-home-1') })));
    await waitFor(() => expect(shownPrompts.get('cw-home-1')?.choices).toHaveLength(2));
    const p = shownPrompts.get('cw-home-1')!;
    const yes = allowChoice(p)!;
    expect(yes.label).toBe('Yes, I trust this folder');
    term['cw-home-1'] = TRUST_ON_YES;
    expect(await answerShown('cw-home-1', p, yes)).toBeNull();
    expect(sent('cw-home-1')).toEqual([{ keys: ['Enter'], expect: SIG }]);
    expect(allowChoice(parsePrompt(PERMISSION))?.key).toBe('1');
    expect(allowChoice(parsePrompt(' Exit plan mode?\n ❯ 1. No, keep planning\n   2. Yes\n'))).toBeUndefined();
  });
});

describe.skipIf(!reactDevBuild)('PromptButtons (Needs you, the terminal\'s quick bar): the folder-trust question', () => {
  it('shows its choices without numbers, "Yes" as the main one, and presses their keys', async () => {
    term['cw-home-1'] = TRUST;
    render(createElement(PromptButtons, { tmux: 'cw-home-1', active: true }));
    const yes = await screen.findByRole('button', { name: 'Yes, I trust this folder' });
    const no = screen.getByRole('button', { name: 'No, exit' });
    expect(yes.className).toContain('primary');
    expect(no.className).not.toContain('primary');
    fireEvent.click(yes);
    await waitFor(() => expect(sent('cw-home-1')).toEqual([{ keys: ['Down', 'Enter'], expect: SIG }]));
  });

  it('numbered choices keep their number', async () => {
    term['cw-test-1'] = PERMISSION;
    render(createElement(PromptButtons, { tmux: 'cw-test-1', active: true }));
    expect((await screen.findByRole('button', { name: '1. Yes' })).className).toContain('primary');
    fireEvent.click(screen.getByRole('button', { name: '3. No' }));
    await waitFor(() => expect(sent('cw-test-1')).toEqual([{ keys: ['3'], expect: parsePrompt(PERMISSION).signature }]));
  });
});
