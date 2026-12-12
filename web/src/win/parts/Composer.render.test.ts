import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/Composer.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// Every request is recorded; `reply` answers it.
const calls: Array<{ path: string; body?: unknown }> = [];
let reply: (path: string) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return reply(p); }) };
});
vi.mock('./MicButton', () => ({ default: () => null }));

const { default: Composer } = await import('./Composer');
const { useApp } = await import('../../store/app');

const session = { id: 'S1', tmux: 'cw-p-1', project: 'p', cwd: '/p', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Composer, { session })));
const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;
/** Another CodeWorks window of this browser changed the draft (the storage event only reaches the other windows). */
const otherWindowWrites = (key: string, newValue: string | null) => act(() => { window.dispatchEvent(new StorageEvent('storage', { key, newValue })); });

beforeEach(() => {
  calls.length = 0;
  reply = () => ({});
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [], sessions: [], activeTmux: null, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); cleanup(); });

describe.skipIf(!reactDevBuild)('the box says it is open while mounted (boxOpen.ts), and keeps text that went to its draft meanwhile', () => {
  it('open while mounted, closed after; cw-insert adds to it; draft text written between its first render and its layout effect shows', async () => {
    const { boxOpen, putInMessageBox } = await import('./messageBox');
    const { useWorkbook } = await import('../workbook');
    expect(boxOpen('S1')).toBe(false);
    localStorage.setItem('cw-draft:S1', 'Look at');
    // Rendered after the Composer, before any layout effect: as if text arrived for the box while it was mounting.
    const Late = () => { localStorage.setItem('cw-draft:S1', 'Look at /p/a.png'); return null; };
    const r = render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Composer, { session }), createElement(Late)));
    expect(boxOpen('S1')).toBe(true);
    expect(box().value).toBe('Look at /p/a.png');
    useWorkbook.setState({ sheets: [{ sessionId: 'S1', tmux: 'cw-p-1', cwd: '/p', layout: { cols: [{ id: 'c', size: 100, windows: [{ id: 'w', view: 'conversation', size: 100, scale: 1 }] }] } }] as never, active: 'S1' });
    await act(async () => { expect(await putInMessageBox(session, 'please')).toBe('conversation'); });
    expect(box().value).toBe('Look at /p/a.png please');
    r.unmount();
    expect(boxOpen('S1')).toBe(false);
    useWorkbook.setState({ sheets: [], active: null });
  });
});

describe.skipIf(!reactDevBuild)('one draft in two Conversation windows of a session (main and an extra screen)', () => {
  it('a box the owner clicked into earlier still follows the other window once this window lost focus, and empties when that one sends', () => {
    show();
    act(() => { box().focus(); });
    expect(document.activeElement).toBe(box());
    // The owner went to the other screen's window: this window lost focus, but its focused element is still the box.
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    otherWindowWrites('cw-draft:S1', 'typed on Screen 2');
    expect(box().value).toBe('typed on Screen 2');
    // Sent there (the draft removed): gone here too, so it can't be sent a second time from this box.
    otherWindowWrites('cw-draft:S1', null);
    expect(box().value).toBe('');
  });

  it('while the owner types here (this window has focus and the cursor is in the box), another window does not overwrite it', () => {
    show();
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    act(() => { box().focus(); });
    fireEvent.change(box(), { target: { value: 'mine' } });
    otherWindowWrites('cw-draft:S1', 'from the other window');
    expect(box().value).toBe('mine');
    expect(localStorage.getItem('cw-draft:S1')).toBe('mine');
  });

  it('follows while the cursor is elsewhere in this window, and ignores another session\'s draft', () => {
    show();
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    otherWindowWrites('cw-draft:S1', 'from the other window');
    expect(box().value).toBe('from the other window');
    otherWindowWrites('cw-draft:S2', 'another session');
    expect(box().value).toBe('from the other window');
  });
});

describe.skipIf(!reactDevBuild)('Upload and Handoff in the toolbar', () => {
  it('Upload opens the file explorer; the picked files are saved with the session and their paths go into the box', async () => {
    reply = (p) => (p.endsWith('/drop') ? { files: [{ path: '/p/.codeworks/uploads/a.png' }, { path: '/p/.codeworks/uploads/my notes.txt' }] } : {});
    show();
    const input = screen.getByTestId('composer-upload-input') as HTMLInputElement;
    const pick = vi.spyOn(input, 'click').mockImplementation(() => undefined);
    fireEvent.click(screen.getByTestId('composer-upload'));
    expect(pick).toHaveBeenCalledOnce();

    Object.defineProperty(input, 'files', { value: [new File(['x'], 'a.png', { type: 'image/png' }), new File(['y'], 'my notes.txt', { type: 'text/plain' })], configurable: true });
    fireEvent.change(input);
    await waitFor(() => expect(box().value).toBe('/p/.codeworks/uploads/a.png "/p/.codeworks/uploads/my notes.txt"'));
    const drop = calls.find((c) => c.path === '/api/sessions/cw-p-1/drop');
    expect((drop?.body as FormData).getAll('file').map((f) => (f as File).name)).toEqual(['a.png', 'my notes.txt']);
    expect(localStorage.getItem('cw-draft:S1')).toBe(box().value); // the draft, so the box on another screen has them too
  });

  it('Handoff sends its ready-made prompt to the session and leaves a half-typed message in the box', async () => {
    show();
    fireEvent.change(box(), { target: { value: 'half typed' } });
    fireEvent.click(screen.getByTestId('composer-handoff'));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/sessions/cw-p-1/input')).toBe(true));
    const sent = calls.find((c) => c.path === '/api/sessions/cw-p-1/input')!.body as { text: string; submit: boolean };
    expect(sent.text).toMatch(/^Handoff, please \(the owner pressed Handoff in CodeWorks\)/);
    expect(sent.text).toContain('continues here in this same session'); // one click = continue here, fresh
    expect(sent.submit).toBe(true);
    await waitFor(() => expect((screen.getByTestId('composer-handoff') as HTMLButtonElement).disabled).toBe(false));
    expect(box().value).toBe('half typed');
    expect(localStorage.getItem('cw-draft:S1')).toBe('half typed');
  });

  it('the menu beside Handoff has the older way, a new session: the older request, and the server is told "new"', async () => {
    show();
    fireEvent.click(screen.getByTestId('composer-handoff').nextElementSibling!);
    fireEvent.click(await screen.findByTestId('composer-handoff-new'));
    const sends = () => calls.filter((c) => c.path.endsWith('/input') || c.path.endsWith('/handoff'));
    await waitFor(() => expect(sends().map((c) => c.path)).toEqual(['/api/sessions/S1/handoff', '/api/sessions/cw-p-1/input']));
    expect((sends()[1].body as { text: string }).text).toContain('the work continues in a new session');
    expect((sends()[0].body as { mode: string }).mode).toBe('new');
    expect(await screen.findByTestId('composer-handoff-fresh').catch(() => null)).toBeNull(); // the menu closed
  });

  it('Handoff names the file it will ask for first, so CodeWorks watches for it, then sends the request', async () => {
    show();
    fireEvent.click(screen.getByTestId('composer-handoff'));
    const sends = () => calls.filter((c) => c.path.endsWith('/input') || c.path.endsWith('/handoff'));
    await waitFor(() => expect(sends().map((c) => c.path)).toEqual(['/api/sessions/S1/handoff', '/api/sessions/cw-p-1/input']));
    const file = (sends()[0].body as { file: string }).file;
    expect(file).toMatch(/^handoff-\d{4}-\d\d-\d\d-\d{4}\.md$/);
    expect((sends()[1].body as { text: string }).text).toContain(`Write ${file} in the same folder`);
    expect((sends()[0].body as { mode: string }).mode).toBe('fresh');
    calls.length = 0;
    reply = (p) => { if (p.endsWith('/input')) throw new Error('No such terminal session'); return p.endsWith('/handoff') ? { handoff: { askedAt: 4242 } } : {}; };
    fireEvent.click(screen.getByTestId('composer-handoff'));
    await waitFor(() => expect(screen.getByText('Not sent: No such terminal session')).toBeTruthy());
    // The request never went: the handoff noted for it is forgotten again (no day of "waiting for Claude to write…").
    await waitFor(() => expect(calls.find((c) => c.path === '/api/sessions/S1/handoff?askedAt=4242')).toMatchObject({ method: 'DELETE' }));
  });

  it('a Handoff CodeWorks refuses is not typed into the session: the reason shows instead', async () => {
    reply = (p) => { if (p.endsWith('/handoff')) throw new Error("This session has no step checklist (CodeWorks didn't start it), so CodeWorks can't tell where its handoff goes."); return {}; };
    show();
    fireEvent.change(box(), { target: { value: 'half typed' } });
    fireEvent.click(screen.getByTestId('composer-handoff'));
    await waitFor(() => expect(screen.getByText(/Handoff not sent: This session has no step checklist/)).toBeTruthy());
    expect(calls.some((c) => c.path.endsWith('/input'))).toBe(false);
    expect(box().value).toBe('half typed');
    await waitFor(() => expect((screen.getByTestId('composer-handoff') as HTMLButtonElement).disabled).toBe(false));
  });
});

describe.skipIf(!reactDevBuild)('Error cleanup in the toolbar', () => {
  const inProject = () => useApp.setState({ projects: [{ name: 'p', path: '/p' }] as never });
  const button = () => screen.getByTestId('composer-error-cleanup') as HTMLButtonElement;

  it('sits right after Handoff, reads "Error cleanup", and sends its prompt as Handoff does, leaving a half-typed message', async () => {
    inProject();
    show();
    const handoff = screen.getByTestId('composer-handoff');
    expect(handoff.closest('div')!.nextElementSibling).toBe(button()); // Handoff is a split button: its main part, and a menu beside it
    expect(button().textContent).toBe('Error cleanup');
    expect(button().disabled).toBe(false);
    expect(button().title).toMatch(/^Ask Claude to fix this project's open errors in the Error inbox/);
    fireEvent.change(box(), { target: { value: 'half typed' } });
    fireEvent.click(button());
    await waitFor(() => expect(calls.some((c) => c.path === '/api/sessions/cw-p-1/input')).toBe(true));
    const sent = calls.find((c) => c.path === '/api/sessions/cw-p-1/input')!.body as { text: string; submit: boolean };
    expect(sent.text).toMatch(/^CodeWorks › Error cleanup \(the owner pressed Error cleanup in CodeWorks\)/);
    expect(sent.text).toContain('mcp__codeworks-bridge__error_inbox_list');
    expect(sent.submit).toBe(true);
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(box().value).toBe('half typed');
    // It names no handoff file: CodeWorks watches for nothing.
    expect(calls.some((c) => c.path.endsWith('/handoff'))).toBe(false);
  });

  it('is greyed out while a message is going', async () => {
    inProject();
    let release: () => void = () => undefined;
    reply = (p) => (p.endsWith('/input') ? new Promise((r) => { release = () => r({}); }) : {});
    show();
    fireEvent.click(button());
    await waitFor(() => expect(button().disabled).toBe(true));
    await act(async () => { release(); });
    await waitFor(() => expect(button().disabled).toBe(false));
  });

  it("is greyed out, saying why, for a session on another box and for one whose folder isn't in a project", () => {
    inProject();
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Composer, { session: { ...session, host: 'lab' } as SessionView })));
    expect(button().disabled).toBe(true);
    expect(button().title).toBe("Error cleanup works only for sessions on this server: this session runs on lab, and the Error inbox holds this server's errors only.");
    cleanup();
    useApp.setState({ projects: [] });
    show();
    expect(button().disabled).toBe(true);
    expect(button().title).toBe("Error cleanup works only for a session in a project: the Error inbox files errors by project, and this session's folder isn't in one.");
    fireEvent.click(button());
    expect(calls.some((c) => c.path.endsWith('/input'))).toBe(false);
  });
});

describe.skipIf(!reactDevBuild)('Temp cleanup in the toolbar', () => {
  const button = () => screen.getByTestId('composer-temp-cleanup') as HTMLButtonElement;
  const GB = 1024 ** 3;
  const state = { at: 1, walkedAt: 1, walking: false, root: '/tmp', limit: { source: 'quota', bytes: 12 * GB, used: 6 * GB, percent: 50 }, seen: 0, unseen: 0,
    sessions: [{ id: 'S1', slug: '-p', folder: '/tmp/claude-1000/-p/S1', project: '/p', bytes: GB, files: 4, newest: 1 }], projects: [],
    loose: { bytes: 0, count: 0, patterns: [], more: 0 }, shared: { bytes: 0, files: 0 } };

  it('sits right after Error cleanup, with the Temp gauge after it, and sends its message with the session\'s own items', async () => {
    useApp.setState({ projects: [{ name: 'p', path: '/p' }] as never, tempSpace: state as never });
    reply = (p) => (p === '/api/temp-space/session/S1' ? { state, session: { ...state.sessions[0], items: [{ path: 'scratchpad/manual', bytes: GB, files: 3, newest: 1 }] }, mine: state.sessions, removable: [], endedDays: 3, looseItems: [] } : {});
    show();
    expect(screen.getByTestId('composer-error-cleanup').nextElementSibling).toBe(button());
    expect(button().nextElementSibling).toBe(screen.getByTestId('temp-meter'));
    expect(button().textContent).toBe('Temp cleanup');
    expect(button().title).toMatch(/^Ask Claude to clear out its own temp files in \/tmp/);
    fireEvent.change(box(), { target: { value: 'half typed' } });
    fireEvent.click(button());
    await waitFor(() => expect(calls.some((c) => c.path === '/api/sessions/cw-p-1/input')).toBe(true));
    const sent = calls.find((c) => c.path === '/api/sessions/cw-p-1/input')!.body as { text: string; submit: boolean };
    expect(sent.text).toMatch(/^CodeWorks › Temp cleanup \(the owner pressed Temp cleanup in CodeWorks\)/);
    expect(sent.text).toContain('- `scratchpad/manual`: 1.0 GB, 3 entries');
    expect(sent.submit).toBe(true);
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(box().value).toBe('half typed');
  });

  it("sends nothing, and says so, when the measurement can't be read", async () => {
    useApp.setState({ projects: [{ name: 'p', path: '/p' }] as never });
    reply = (p) => { if (p.startsWith('/api/temp-space/session/')) throw new Error('offline'); return {}; };
    show();
    fireEvent.click(button());
    await waitFor(() => expect(screen.getByText("Temp cleanup: couldn't read the temp space measurement (offline). Nothing was sent.")).toBeTruthy());
    expect(calls.some((c) => c.path.endsWith('/input'))).toBe(false);
  });

  it("is greyed out, saying why, for a session on another box and for one whose folder isn't in a project", () => {
    useApp.setState({ projects: [{ name: 'p', path: '/p' }] as never });
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Composer, { session: { ...session, host: 'lab' } as SessionView })));
    expect(button().disabled).toBe(true);
    expect(button().title).toBe('Temp space is measured on this server only: this session runs on lab.');
    cleanup();
    useApp.setState({ projects: [] });
    show();
    expect(button().disabled).toBe(true);
    expect(button().title).toMatch(/^Temp cleanup works only for a session in a project/);
  });
});

describe.skipIf(!reactDevBuild)("Error cleanup goes by the project the session was started in", () => {
  it("stays usable after Claude cd's out of the project, and the server lists that project's errors (never the folder's)", () => {
    useApp.setState({ projects: [{ name: 'p', path: '/p' }] as never });
    const moved = { ...session, cwd: '/elsewhere/tmp', taskFile: '/p/.codeworks/task-S1aaaaaa.md' } as SessionView;
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Composer, { session: moved })));
    const button = screen.getByTestId('composer-error-cleanup') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
  });
});

describe.skipIf(!reactDevBuild)('the commands and agents lists name the session', () => {
  // The server answers a box session's lookups with empty lists, but only when it is told which session asks: a box
  // session's folder can be the same path as a this server project.
  const boxSession = { ...session, id: '0b6c3c1e-1f0a-4c1e-9f7a-1a2b3c4d5e6f', tmux: 'cw-p-2', host: 'lab' } as unknown as SessionView;
  const showWith = (v: SessionView) => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Composer, { session: v })));
  const asked = (route: string) => calls.map((c) => c.path).filter((p) => p.startsWith(route));

  it('typing "/" asks for the commands with the session id (and the project when the folder is in one)', async () => {
    useApp.setState({ projects: [{ name: 'p', path: '/p' }] as never });
    reply = (p) => (p.startsWith('/api/commands') ? { commands: [] } : {});
    showWith(boxSession);
    fireEvent.change(box(), { target: { value: '/' } });
    await waitFor(() => expect(asked('/api/commands')).toEqual([`/api/commands?project=%2Fp&session=${boxSession.id}`]));
  });

  it('opening the Agent menu asks for the subagents with the session id, also for a folder outside any project', async () => {
    reply = (p) => (p.startsWith('/api/subagents') ? { agents: [] } : {});
    showWith(boxSession);
    fireEvent.click(screen.getByRole('button', { name: /^Agent:/ }));
    await waitFor(() => expect(asked('/api/subagents')).toEqual([`/api/subagents?session=${boxSession.id}`]));
  });
});

describe.skipIf(!reactDevBuild)('typing in the message box (Up next)', () => {
  it('tells the server the session is being typed in, at most every 15 seconds, so a lined-up job waits', () => {
    const typing = { ...session, id: 'S-typing' } as SessionView;
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Composer, { session: typing })));
    fireEvent.change(box(), { target: { value: 'h' } });
    fireEvent.change(box(), { target: { value: 'he' } });
    expect(calls.filter((c) => c.path === '/api/sessions/S-typing/typing')).toHaveLength(1);
  });
});

describe.skipIf(!reactDevBuild)('Send and control characters (review 2026-10-16, round 2)', () => {
  const showSent = (onSent: (t: string) => void) => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Composer, { session, onSent })));
  const inputs = () => calls.filter((c) => c.path === '/api/sessions/cw-p-1/input');

  it('a box holding only control characters sends nothing (no Enter goes to the session) and says why', async () => {
    const onSent = vi.fn();
    showSent(onSent);
    fireEvent.change(box(), { target: { value: '\x1b\u009b\x7f' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByText(/Nothing to send: the message box holds only control characters/)).toBeTruthy());
    expect(inputs()).toEqual([]);
    expect(onSent).not.toHaveBeenCalled();
    expect(box().value).toBe('\x1b\u009b\x7f');
  });

  it('a box of only vertical tabs or form feeds (which trim() also takes out) says why on Enter and sends nothing', async () => {
    for (const value of ['\u000b', '\u000c', '\u000b\u000c\n']) {
      const onSent = vi.fn();
      showSent(onSent);
      fireEvent.change(box(), { target: { value } });
      fireEvent.keyDown(box(), { key: 'Enter' });
      await waitFor(() => expect(screen.getByText(/Nothing to send: the message box holds only control characters/)).toBeTruthy());
      expect(inputs()).toEqual([]);
      expect(onSent).not.toHaveBeenCalled();
      expect(box().value).toBe(value);
      cleanup();
    }
  });

  it('a box of only line ends shows no note (nothing was taken out)', async () => {
    show();
    fireEvent.change(box(), { target: { value: '\r\n' } });
    fireEvent.keyDown(box(), { key: 'Enter' });
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByText(/Nothing to send/)).toBeNull();
    expect(inputs()).toEqual([]);
  });

  it('what goes and what the waiting bubble holds is the cleaned text the server types', async () => {
    const onSent = vi.fn();
    showSent(onSent);
    fireEvent.change(box(), { target: { value: 'fix\x1b[201~ the\u009b header\r\nplease' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(onSent).toHaveBeenCalled());
    expect(inputs().map((c) => (c.body as { text: string }).text)).toEqual(['fix[201~ the header\nplease']);
    expect(onSent).toHaveBeenCalledWith('fix[201~ the header\nplease');
  });
});

describe.skipIf(!reactDevBuild)('Send while Claude\'s question picker covers the input line (server/src/services/pickerReply.ts)', () => {
  const showSent = (onSent: (t: string) => void) => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Composer, { session, onSent })));
  const NOTE = 'Claude\'s question was open, so your message went in as your answer to it (typed into its "Type something" box).';

  it('typed in as the answer: says so in plain words, empties the box, and no waiting bubble (it never shows as his message)', async () => {
    reply = (p) => (p.endsWith('/input') ? { ok: true, dismissed: true, how: 'answered', note: NOTE } : {});
    const onSent = vi.fn();
    showSent(onSent);
    fireEvent.change(box(), { target: { value: 'figure it out and fix it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByTestId('composer-picker-note').textContent).toBe(NOTE));
    expect(onSent).not.toHaveBeenCalled();
    expect(box().value).toBe('');
  });

  it('closed with "Chat about this" (or Esc) and then sent: says which, and the message waits as a bubble as usual', async () => {
    const chat = 'Claude\'s question was open and had no box CodeWorks could type your words into, so it picked "Chat about this" (Claude is told you\'d rather talk it over) and then sent your message.';
    reply = (p) => (p.endsWith('/input') ? { ok: true, dismissed: true, how: 'chat', note: chat } : {});
    const onSent = vi.fn();
    showSent(onSent);
    fireEvent.change(box(), { target: { value: 'never mind those' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByTestId('composer-picker-note').textContent).toBe(chat));
    expect(onSent).toHaveBeenCalledWith('never mind those');
  });

  it('the note goes with the next send, and a refusal shows in red instead (the message stays in the box)', async () => {
    reply = (p) => (p.endsWith('/input') ? { ok: true, how: 'answered', note: NOTE } : {});
    show();
    fireEvent.change(box(), { target: { value: 'one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByTestId('composer-picker-note')).toBeTruthy());
    reply = (p) => { if (p.endsWith('/input')) throw new Error("Claude's question didn't close, so your message wasn't typed."); return {}; };
    fireEvent.change(box(), { target: { value: 'two' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByText(/Not sent: Claude's question didn't close/)).toBeTruthy());
    expect(screen.queryByTestId('composer-picker-note')).toBeNull();
    expect(box().value).toBe('two');
  });
});

describe.skipIf(!reactDevBuild)("the owner's word on a console job (help console-word)", () => {
  const sentBody = () => calls.filter((c) => c.path === '/api/sessions/cw-p-1/input').at(-1)!.body as Record<string, unknown>;
  const sendTyped = async (text: string) => {
    fireEvent.change(box(), { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(box().value).toBe(''));
  };

  it("Send names the console job card that has shown for 3 s, and none sooner or for another session's card", async () => {
    const { useCardShown } = await import('./consoleJobs');
    show();
    useCardShown.getState().show('S1', 'k3', Date.now() - 1000);
    await sendTyped('approved');
    expect(sentBody().consoleJobs).toBeUndefined(); // on screen only a second
    useCardShown.setState({ shown: { S1: { id: 'k3', since: Date.now() - 4000, n: 1 }, S2: { id: 'k9', since: 0, n: 1 } } });
    await sendTyped('approved');
    expect(sentBody()).toMatchObject({ text: 'approved', submit: true, consoleJobs: ['k3'] });
    expect(sentBody().word).toBeUndefined();
    useCardShown.setState({ shown: {} });
  });

  it('text CodeWorks put in the box (a Pick, Fix with Claude, dropped files) is sent with word: false until the box is empty again', async () => {
    show();
    act(() => { window.dispatchEvent(new CustomEvent('cw-insert', { detail: { sessionId: 'S1', text: '| <button> "Continue"' } })); });
    expect(box().value).toBe('| <button> "Continue"');
    fireEvent.change(box(), { target: { value: `${box().value}\nmake it bigger, go` } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(box().value).toBe(''));
    expect(sentBody().word).toBe(false);
    await sendTyped('approved'); // typed into an empty box: his own again
    expect(sentBody().word).toBeUndefined();
  });

  it('text CodeWorks put in the saved draft (its tab was not showing) keeps counting as inserted after a reload, until the box is empty', async () => {
    const { markInserted } = await import('./messageBox');
    localStorage.setItem('cw-draft:S1', 'Fix this error from CodeWorks\' error inbox. Error: "approved"');
    markInserted('S1'); // what putInMessageBox does for a tab that isn't showing (appendDraft)
    show(); // the box loads the draft, as after a reload or a tab switch
    expect(box().value).toContain('error inbox');
    fireEvent.change(box(), { target: { value: `${box().value} ok go` } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(box().value).toBe(''));
    expect(sentBody().word).toBe(false);
    expect(localStorage.getItem('cw-draft-inserted:S1')).toBeNull(); // emptied with the box
    await sendTyped('approved');
    expect(sentBody().word).toBeUndefined();
  });
});
