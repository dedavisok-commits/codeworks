import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import type { BoxEntry, BoxStatus, PrepareStep } from './Boxes';
import { useApp } from '../../store/app';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Settings/Boxes.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const { default: Boxes } = await import('./Boxes');

/** One of the server's own refusals (server/src/services/remote/boxes.ts). */
const ROOT_REFUSED = '"Lamp two" can\'t use root: pick a normal account on that box';
const SSH_PORT_REFUSED = 'The SSH port of "Lamp two" must be a whole number from 1 to 65535';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// A stand-in CodeWorks server for GET and PUT /api/boxes: it refuses root and an SSH port that isn't a number, as the
// real one does, and saves the rest. It also answers the box status, the key line and Prepare box from `srv`.
const srv = {
  boxes: [] as BoxEntry[],
  calls: [] as Array<{ method: string; path: string; body?: unknown }>,
  status: {} as Record<string, Partial<BoxStatus>>,
  /** Prepare box's answer; a function lets a test hold it back. */
  prepare: null as null | (() => Promise<Response>),
  keyNote: null as string | null,
};
const fullStatus = (id: string): BoxStatus => ({ id, connected: false, lastError: null, since: null, prepared: false, hostKey: null, prepare: null, preparedTarget: null, ...srv.status[id] });
async function serve(path: string, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? 'GET';
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
  srv.calls.push({ method, path, body });
  if (path === '/api/boxes/status') return json(200, { boxes: srv.boxes.map((b) => fullStatus(b.id)) });
  const key = /^\/api\/boxes\/([a-z0-9-]+)\/key-line$/.exec(path);
  if (key) return json(200, { line: `restrict,from="${srv.keyNote ? 'BUILDBOX-ADDRESS' : '192.168.202.103'}" ssh-ed25519 AAAATEST codeworks@test`, from: srv.keyNote ? null : '192.168.202.103', note: srv.keyNote });
  if (/^\/api\/boxes\/[a-z0-9-]+\/prepare$/.test(path) && method === 'POST') return srv.prepare ? await srv.prepare() : json(404, { error: 'Not found' });
  if (path === '/api/boxes' && method === 'PUT') {
    const list = (body as { boxes: BoxEntry[] }).boxes;
    if (list.some((b) => b.user === 'root')) return json(400, { error: ROOT_REFUSED });
    if (list.some((b) => b.sshPort !== undefined && b.sshPort !== null && typeof b.sshPort !== 'number')) return json(400, { error: SSH_PORT_REFUSED });
    srv.boxes = list;
    return json(200, { boxes: srv.boxes });
  }
  if (path === '/api/boxes') return json(200, { boxes: srv.boxes });
  return json(404, { error: 'Not found' });
}

const card = () => document.querySelector('[data-card="boxes"]') as HTMLElement;
const type = (label: string, value: string) => fireEvent.change(within(card()).getByLabelText(label), { target: { value } });
const fill = (o: { user?: string; sshPort?: string } = {}) => {
  type('Name shown in CodeWorks', 'Lamp two');
  type('Box id used in session names', 'lamp2');
  type('Address', '192.168.200.102');
  type('User', o.user ?? 'owner');
  type('SSH port', o.sshPort ?? '2222');
  type('Project folders on the box', '/home/owner/projects\n/srv/apps\n');
  fireEvent.click(within(card()).getByLabelText('Has snap'));
};
const saveButton = () => within(card()).getByRole('button', { name: 'Save boxes' }) as HTMLButtonElement;
const puts = () => srv.calls.filter((c) => c.method === 'PUT');

/** Another window or device saved the settings: this window's store loads them again (App.tsx does that on the news). */
const settingsLoadedWith = (boxes: BoxEntry[]) => act(() => { useApp.setState({ settings: { boxes } as never }); });
const lamp = (id: string, label: string): BoxEntry => ({ id, label, address: `${id}.lan`, user: 'owner', sshPort: 22, projectRoots: [`/srv/${id}`], hasSnap: false });

beforeEach(() => {
  useApp.setState({ settings: null });
  Object.assign(srv, { boxes: [], calls: [], status: {}, prepare: null, keyNote: null });
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => serve(path, init)));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.skipIf(!reactDevBuild)('Settings › Other boxes', () => {
  it('starts empty, says nothing connects until a box is prepared, and Save boxes is greyed out', async () => {
    render(createElement(Boxes));
    await waitFor(() => expect(card().textContent).toContain('No other boxes: sessions run on this server only.'));
    expect(card().textContent).toContain('Nothing connects to a box until it is prepared');
    expect(saveButton().disabled).toBe(true);
    expect(srv.calls).toEqual([{ method: 'GET', path: '/api/boxes', body: undefined }]);
  });

  it('Add box: the form needs the required fields, puts the box on the list, and Save boxes sends the whole list', async () => {
    render(createElement(Boxes));
    await waitFor(() => expect(card().textContent).toContain('No other boxes'));
    fireEvent.click(within(card()).getByRole('button', { name: 'Add box' }));
    const add = within(card()).getByRole('button', { name: 'Add to list' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    // One-way for every box: nothing on a box reports back, so there is no report port to set.
    expect(within(card()).queryByLabelText('Report port')).toBeNull();
    expect(within(card()).queryByLabelText(/report/i)).toBeNull();
    fill();
    expect(add.disabled).toBe(false);
    fireEvent.click(add);

    const row = card().querySelector('[data-box="lamp2"]') as HTMLElement;
    expect(row.textContent).toContain('Lamp two');
    expect(row.textContent).toContain('owner@192.168.200.102 port 2222');
    expect(row.textContent).toContain('Not saved yet');
    expect(saveButton().disabled).toBe(false);

    // Not saved yet: nothing to prepare, and no key line asked for.
    expect(card().querySelector('[data-box-setup]')).toBeNull();
    fireEvent.click(saveButton());
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]).toEqual({ method: 'PUT', path: '/api/boxes', body: { boxes: [
      { id: 'lamp2', label: 'Lamp two', address: '192.168.200.102', user: 'owner', sshPort: 2222, projectRoots: ['/home/owner/projects', '/srv/apps'], hasSnap: true },
    ] } });
    await waitFor(() => expect(saveButton().disabled).toBe(true));
    expect(card().textContent).not.toContain('Not saved yet');
    expect(card().textContent).not.toMatch(/report port/i);
    expect(within(card()).queryByRole('alert')).toBeNull();
  });

  it('shows the server\'s refusal in red (role=alert), keeps the unsaved list, and Revert puts the saved one back', async () => {
    render(createElement(Boxes));
    await waitFor(() => expect(card().textContent).toContain('No other boxes'));
    fireEvent.click(within(card()).getByRole('button', { name: 'Add box' }));
    fill({ user: 'root' });
    fireEvent.click(within(card()).getByRole('button', { name: 'Add to list' }));
    fireEvent.click(saveButton());

    const alert = await within(card()).findByRole('alert');
    expect(alert.textContent).toBe(ROOT_REFUSED);
    expect(srv.boxes).toEqual([]);
    expect(card().querySelector('[data-box="lamp2"]')).toBeTruthy();
    expect(saveButton().disabled).toBe(false);

    fireEvent.click(within(card()).getByRole('button', { name: 'Revert' }));
    expect(card().querySelector('[data-box="lamp2"]')).toBeNull();
    expect(within(card()).queryByRole('alert')).toBeNull();
  });

  it('Edit changes a saved box and Remove takes one off; Save boxes sends what is left', async () => {
    srv.boxes = [
      { id: 'lamp2', label: 'Lamp two', address: '192.168.200.102', user: 'owner', sshPort: 22, projectRoots: ['/srv/a'], hasSnap: false },
      { id: 'lamp3', label: 'Lamp three', address: 'lamp3', user: 'owner', sshPort: 22, projectRoots: ['/srv/b'], hasSnap: false },
    ];
    render(createElement(Boxes));
    await waitFor(() => expect(card().querySelector('[data-box="lamp3"]')).toBeTruthy());
    fireEvent.click(within(card()).getByRole('button', { name: 'Edit Lamp two' }));
    expect((within(card()).getByLabelText('Project folders on the box') as HTMLTextAreaElement).value).toBe('/srv/a');
    type('Name shown in CodeWorks', 'Lamp 2');
    fireEvent.click(within(card()).getByRole('button', { name: 'Update' }));
    // Edited under the same box id it is still the saved box; given a new id it is a box not saved yet.
    expect(card().querySelector('[data-box="lamp2"]')!.textContent).not.toContain('Not saved yet');
    fireEvent.click(within(card()).getByRole('button', { name: 'Edit Lamp three' }));
    type('Box id used in session names', 'lamp9');
    fireEvent.click(within(card()).getByRole('button', { name: 'Update' }));
    expect(card().querySelector('[data-box="lamp9"]')!.textContent).toContain('Not saved yet');
    fireEvent.click(within(card()).getByRole('button', { name: 'Remove Lamp three' }));
    fireEvent.click(saveButton());
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]!.body).toEqual({ boxes: [{ id: 'lamp2', label: 'Lamp 2', address: '192.168.200.102', user: 'owner', sshPort: 22, projectRoots: ['/srv/a'], hasSnap: false }] });
  });

  it('a port that is not a whole number goes to the server as typed, and its refusal shows (it is not quietly made 22)', async () => {
    render(createElement(Boxes));
    await waitFor(() => expect(card().textContent).toContain('No other boxes'));
    fireEvent.click(within(card()).getByRole('button', { name: 'Add box' }));
    fill({ sshPort: 'abc' });
    fireEvent.click(within(card()).getByRole('button', { name: 'Add to list' }));
    fireEvent.click(saveButton());
    const alert = await within(card()).findByRole('alert');
    expect(alert.textContent).toBe(SSH_PORT_REFUSED);
    expect((puts()[0]!.body as { boxes: Array<{ sshPort: unknown }> }).boxes[0]!.sshPort).toBe('abc');
    expect(srv.boxes).toEqual([]);
  });

  it('loads the list again when it is saved elsewhere and nothing here is unsaved', async () => {
    srv.boxes = [lamp('lamp2', 'Lamp two')];
    render(createElement(Boxes));
    await waitFor(() => expect(card().querySelector('[data-box="lamp2"]')).toBeTruthy());
    srv.boxes = [lamp('lamp2', 'Lamp two'), lamp('lamp3', 'Lamp three')];
    settingsLoadedWith(srv.boxes);
    await waitFor(() => expect(card().querySelector('[data-box="lamp3"]')).toBeTruthy());
    expect(saveButton().disabled).toBe(true);
    expect(within(card()).queryByRole('button', { name: 'Revert' })).toBeNull();
    expect(within(card()).queryByRole('status')).toBeNull();
  });

  it('with unsaved changes, keeps them, says the list changed elsewhere, and Revert loads the new list', async () => {
    srv.boxes = [lamp('lamp2', 'Lamp two'), lamp('lamp3', 'Lamp three')];
    render(createElement(Boxes));
    await waitFor(() => expect(card().querySelector('[data-box="lamp3"]')).toBeTruthy());
    fireEvent.click(within(card()).getByRole('button', { name: 'Remove Lamp three' }));
    srv.boxes = [lamp('lamp2', 'Lamp two'), lamp('lamp3', 'Lamp three'), lamp('lamp4', 'Lamp four')];
    settingsLoadedWith(srv.boxes);

    const note = await within(card()).findByRole('status');
    expect(note.textContent).toContain('changed somewhere else');
    expect(card().querySelector('[data-box="lamp3"]')).toBeNull();
    expect(card().querySelector('[data-box="lamp4"]')).toBeNull();
    expect(saveButton().disabled).toBe(false);

    fireEvent.click(within(card()).getByRole('button', { name: 'Revert' }));
    expect(card().querySelector('[data-box="lamp3"]')).toBeTruthy();
    expect(card().querySelector('[data-box="lamp4"]')).toBeTruthy();
    expect(within(card()).queryByRole('status')).toBeNull();
    expect(saveButton().disabled).toBe(true);
  });

  it('with the form open, keeps it and says the list changed elsewhere; a save announces itself to other windows', async () => {
    srv.boxes = [lamp('lamp2', 'Lamp two')];
    const heard: unknown[] = [];
    const { subscribe } = await import('../../lib/channel');
    const unsub = subscribe((m) => heard.push(m));
    render(createElement(Boxes));
    await waitFor(() => expect(card().querySelector('[data-box="lamp2"]')).toBeTruthy());
    fireEvent.click(within(card()).getByRole('button', { name: 'Add box' }));
    srv.boxes = [lamp('lamp2', 'Lamp 2')];
    settingsLoadedWith(srv.boxes);
    await within(card()).findByRole('status');
    expect(within(card()).getByRole('group', { name: 'New box' })).toBeTruthy();
    expect(card().textContent).toContain('Lamp two');

    fireEvent.click(within(card()).getByRole('button', { name: 'Revert' }));
    expect(within(card()).queryByRole('group', { name: 'New box' })).toBeNull();
    expect(card().textContent).toContain('Lamp 2');

    fireEvent.click(within(card()).getByRole('button', { name: 'Remove Lamp 2' }));
    fireEvent.click(saveButton());
    await waitFor(() => expect(heard).toContainEqual({ t: 'settings' }));
    unsub();
  });
  const step = (id: string, state: PrepareStep['state'], detail = `${id} detail`): PrepareStep => ({ id, title: `Title of ${id}`, state, detail });
  const setup = () => card().querySelector('[data-box-setup="lamp2"]') as HTMLElement;

  it('under a saved box: its connection, prepared state, host key, and the key line with Copy and what it means', async () => {
    srv.boxes = [lamp('lamp2', 'Lamp two')];
    srv.status.lamp2 = { connected: false, lastError: 'Connection refused', hostKey: 'ED25519 SHA256:abcdef' };
    const writes: string[] = [];
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (t: string) => { writes.push(t); } } });
    render(createElement(Boxes));
    await waitFor(() => expect(setup()?.querySelector('[data-part="key-line"]')).toBeTruthy());
    await waitFor(() => expect(setup().querySelector('[data-part="connection"]')!.textContent).toBe('Not connected: Connection refused'));
    expect(setup().querySelector('[data-part="prepared"]')!.textContent).toBe('Not yet');
    expect(setup().textContent).toContain('ED25519 SHA256:abcdef');
    expect(setup().querySelector('[data-part="key-line"]')!.textContent).toBe('restrict,from="192.168.202.103" ssh-ed25519 AAAATEST codeworks@test');
    expect(setup().textContent).toContain("On the box, add this line to owner's ~/.ssh/authorized_keys. It lets CodeWorks in to run commands only: no terminal, no forwarding of any kind, and only from this server");
    fireEvent.click(within(setup()).getByRole('button', { name: 'Copy the key line for Lamp two' }));
    await waitFor(() => expect(writes).toEqual(['restrict,from="192.168.202.103" ssh-ed25519 AAAATEST codeworks@test']));
    await waitFor(() => expect(within(setup()).getByRole('button', { name: 'Copy the key line for Lamp two' }).textContent).toBe('Copied'));
  });

  it('a key line with a placeholder address says so', async () => {
    srv.boxes = [lamp('lamp2', 'Lamp two')];
    srv.keyNote = 'CodeWorks couldn\'t work out which address this server uses to reach lamp2.lan';
    render(createElement(Boxes));
    const note = await within(card()).findByRole('note');
    expect(note.textContent).toContain('couldn\'t work out which address');
    expect(setup().querySelector('[data-part="key-line"]')!.textContent).toContain('from="BUILDBOX-ADDRESS"');
  });

  it('a prepared, connected box shows so; one edited since it was prepared says to prepare it again', async () => {
    srv.boxes = [lamp('lamp2', 'Lamp two'), lamp('lamp3', 'Lamp three')];
    srv.status.lamp2 = { connected: true, since: Date.UTC(2026, 9, 14, 12), prepared: true, prepare: { running: false, prepared: true, at: Date.UTC(2026, 9, 14, 11), steps: [step('connect', 'passed', 'Connected as owner@lamp2.lan.')] } };
    srv.status.lamp3 = { preparedTarget: 'owner@192.168.200.106:22' };
    render(createElement(Boxes));
    await waitFor(() => expect(setup()?.querySelector('[data-part="connection"]')!.textContent).toMatch(/^Connected since /));
    expect(setup().querySelector('[data-part="prepared"]')!.textContent).toMatch(/^Yes, on /);
    expect(setup().querySelector('[data-step="connect"]')!.textContent).toContain('Connected as owner@lamp2.lan.');
    const three = card().querySelector('[data-box-setup="lamp3"]') as HTMLElement;
    expect(three.querySelector('[data-part="prepared"]')!.textContent).toContain('it was prepared as owner@192.168.200.106:22');
  });

  it('Prepare box: shows the steps as they come in, then the result with each step passed or failed and its detail', async () => {
    srv.boxes = [lamp('lamp2', 'Lamp two')];
    let answer!: (r: Response) => void;
    srv.prepare = () => new Promise<Response>((r) => { answer = r; });
    render(createElement(Boxes));
    const button = await within(card()).findByRole('button', { name: 'Prepare box Lamp two' }) as HTMLButtonElement;
    fireEvent.click(button);
    await waitFor(() => expect(button.textContent).toBe('Preparing…'));
    expect(button.disabled).toBe(true);
    expect(srv.calls.filter((c) => c.method === 'POST')).toEqual([{ method: 'POST', path: '/api/boxes/lamp2/prepare', body: undefined }]);

    // While it runs the status (asked every second) carries the steps so far.
    srv.status.lamp2 = { prepare: { running: true, prepared: false, at: null, steps: [step('connect', 'passed'), step('user', 'passed')] } };
    await waitFor(() => expect(setup().querySelectorAll('[data-step]').length).toBe(2), { timeout: 3000 });
    expect(setup().textContent).toContain('Checking the next step');

    const steps = [step('connect', 'passed'), step('user', 'passed'), step('tmux', 'failed', 'The box has tmux 3.1c; CodeWorks needs 3.2 or newer.')];
    srv.status.lamp2 = { prepared: false, prepare: { running: false, prepared: false, at: 5, steps } };
    await act(async () => { answer(json(200, { prepared: false, at: 5, target: 'owner@lamp2.lan:22', steps })); });
    await waitFor(() => expect(button.textContent).toBe('Prepare box'));
    expect(button.disabled).toBe(false);
    expect(setup().querySelector('[data-part="prepare-result"]')!.textContent).toMatch(/Not prepared: fix the failed steps/);
    const tmux = setup().querySelector('[data-step="tmux"]') as HTMLElement;
    expect(tmux.dataset.state).toBe('failed');
    expect(tmux.textContent).toContain('Title of tmux');
    expect(tmux.textContent).toContain('(failed)');
    expect(tmux.textContent).toContain('CodeWorks needs 3.2 or newer');
    expect((setup().querySelector('[data-step="connect"]') as HTMLElement).dataset.state).toBe('passed');
    expect(setup().textContent).not.toContain('Checking the next step');

    // Pressed again, it passes.
    const good = [step('connect', 'passed'), step('user', 'passed'), step('tmux', 'passed'), step('rules', 'passed')];
    srv.prepare = async () => json(200, { prepared: true, at: 6, target: 'owner@lamp2.lan:22', steps: good });
    srv.status.lamp2 = { prepared: true, prepare: { running: false, prepared: true, at: 6, steps: good } };
    fireEvent.click(button);
    await waitFor(() => expect(setup().querySelector('[data-part="prepare-result"]')!.textContent).toMatch(/^Prepared: CodeWorks connects to this box by itself/));
    expect(setup().querySelector('[data-part="prepared"]')!.textContent).toMatch(/^Yes/);
  });

  it('a re-run that kept the earlier preparation says it is still prepared, not that the failed steps need fixing', async () => {
    srv.boxes = [lamp('lamp2', 'Lamp two')];
    const kept = 'Nothing on the box was found wrong, so it stays prepared from its earlier run.';
    const steps = [step('connect', 'failed', `CodeWorks couldn't reach the box. ${kept}`), step('user', 'skipped')];
    srv.status.lamp2 = { prepared: true, prepare: { running: false, prepared: true, at: 4, steps: [step('connect', 'passed')] } };
    let answer!: (r: Response) => void;
    srv.prepare = () => new Promise<Response>((r) => { answer = r; });
    render(createElement(Boxes));
    const button = await within(card()).findByRole('button', { name: 'Prepare box Lamp two' }) as HTMLButtonElement;
    await waitFor(() => expect(setup().querySelector('[data-part="prepared"]')!.textContent).toMatch(/^Yes, on /));
    fireEvent.click(button);
    await waitFor(() => expect(button.textContent).toBe('Preparing…'));
    // The status after the run, as the server reports it: prepared.json stays, this run's view carries kept.
    srv.status.lamp2 = { prepared: true, prepare: { running: false, prepared: false, kept: true, at: 7, steps } };
    await act(async () => { answer(json(200, { prepared: false, kept: true, at: 7, target: 'owner@lamp2.lan:22', steps })); });
    await waitFor(() => expect(button.textContent).toBe('Prepare box'));
    const result = setup().querySelector('[data-part="prepare-result"]')!.textContent!;
    expect(result).toMatch(/^Still prepared: this run couldn't reach the box, so the earlier preparation was kept/);
    expect(result).not.toContain('Not prepared');
    expect(setup().querySelector('[data-part="prepared"]')!.textContent).toBe('Yes, from an earlier run');
    expect((setup().querySelector('[data-step="connect"]') as HTMLElement).dataset.state).toBe('failed');
    expect(setup().querySelector('[data-step="connect"]')!.textContent).toContain(kept);
  });

  it('a re-run kept for the sessions running on the box says so, not that the box couldn\'t be reached', async () => {
    srv.boxes = [lamp('lamp2', 'Lamp two')];
    const steps = [step('connect', 'passed'), step('tmux', 'failed', 'The box has tmux 3.1c. Kept: 2 CodeWorks sessions are running there.')];
    srv.status.lamp2 = { prepared: true, prepare: { running: false, prepared: true, at: 4, steps: [step('connect', 'passed')] } };
    srv.prepare = async () => json(200, { prepared: false, kept: true, sessionsKept: 2, at: 8, target: 'owner@lamp2.lan:22', steps });
    render(createElement(Boxes));
    const button = await within(card()).findByRole('button', { name: 'Prepare box Lamp two' }) as HTMLButtonElement;
    await waitFor(() => expect(setup().querySelector('[data-part="prepared"]')!.textContent).toMatch(/^Yes, on /));
    srv.status.lamp2 = { prepared: true, prepare: { running: false, prepared: false, kept: true, sessionsKept: 2, at: 8, steps } };
    fireEvent.click(button);
    await waitFor(() => expect(setup().querySelector('[data-part="prepare-result"]')!.textContent).toMatch(/^Not prepared by this run, but kept: 2 CodeWorks sessions are running there/));
    const result = setup().querySelector('[data-part="prepare-result"]')!.textContent!;
    expect(result).toContain('keeps its connection and the earlier preparation');
    expect(result).not.toContain('couldn\'t reach');
    expect(setup().querySelector('[data-part="prepared"]')!.textContent).toBe('Yes, from an earlier run');
  });

  it('Prepare box waits while the card has unsaved changes, and a refusal shows in red', async () => {
    srv.boxes = [lamp('lamp2', 'Lamp two'), lamp('lamp3', 'Lamp three')];
    srv.prepare = async () => json(409, { error: 'Prepare box is already running for this box' });
    render(createElement(Boxes));
    const button = await within(card()).findByRole('button', { name: 'Prepare box Lamp two' }) as HTMLButtonElement;
    fireEvent.click(within(card()).getByRole('button', { name: 'Remove Lamp three' }));
    expect(button.disabled).toBe(true);
    expect(setup().textContent).toContain('Save boxes (or Revert) first');
    fireEvent.click(within(card()).getByRole('button', { name: 'Revert' }));
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    const alert = await within(card()).findByRole('alert');
    expect(alert.textContent).toBe('Prepare box is already running for this box');
    await waitFor(() => expect(button.textContent).toBe('Prepare box'));
  });
});
