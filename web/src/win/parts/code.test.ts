import { describe, it, expect, vi } from 'vitest';
import { ApiError } from '../../lib/api';
import {
  BAR_TEXT, ABOUT_TEXT, actionError, cleanAddOns, cleanStatus, codeState, editorUrl, frameTitle, projectName, rowLabels, type AddOn,
} from './code';

// The Code window's logic: the frame address, the state from the status, the add-on rows.
vi.mock('../../lib/api', async (orig) => ({ ...(await orig<typeof import('../../lib/api')>()), api: vi.fn() }));

const addOn = (over: Partial<AddOn> = {}): AddOn => ({
  id: 'x.y', name: 'Why', what: 'Does y', version: '1.2.0', licence: 'MIT', publisher: 'Ex', publisherVerified: true, checkedOn: '2026-10-29', checkedNotes: 'clean', installed: null, ...over,
});

describe('editorUrl and the frame title', () => {
  it('encodes the folder', () => {
    expect(editorUrl('/srv/www/shop')).toBe('/code-server/?folder=%2Fsrv%2Fwww%2Fshop');
    expect(editorUrl('/srv/my app&x=1/é')).toBe(`/code-server/?folder=${encodeURIComponent('/srv/my app&x=1/é')}`);
    expect(editorUrl('/a b')).not.toContain(' ');
  });
  it('names the project by its folder', () => {
    expect(projectName('/srv/www/shop')).toBe('shop');
    expect(projectName('/srv/www/shop/')).toBe('shop');
    expect(projectName('/')).toBe('/');
    expect(frameTitle('shop')).toBe('Code: shop');
  });
});

describe('codeState', () => {
  const st = (over: Record<string, unknown>) => cleanStatus({ installed: true, running: true, version: '4.144.0', pinnedVersion: '4.144.0', path: '/usr/bin/code-server', ...over });
  it('is loading until the server has answered', () => { expect(codeState(null, '')).toBe('loading'); });
  it('is error when asking failed', () => { expect(codeState(null, 'down')).toBe('error'); expect(codeState(st({}), 'down')).toBe('error'); });
  it('is not-installed, stopped or running from what the server says', () => {
    expect(codeState(st({ installed: false, running: false }), '')).toBe('not-installed');
    expect(codeState(st({ running: false }), '')).toBe('stopped');
    expect(codeState(st({}), '')).toBe('running');
  });
  it('a malformed status is treated as not installed', () => {
    expect(codeState(cleanStatus(null), '')).toBe('not-installed');
    expect(codeState(cleanStatus({ installed: 'yes', running: 1 }), '')).toBe('not-installed');
  });
});

describe('add-on list cleaning and row labels', () => {
  it('keeps well-formed rows and drops the rest', () => {
    const l = cleanAddOns({
      items: [{ id: 'a.b', name: 'AB', what: 'w', version: '1', licence: 'MIT', publisher: 'P', publisherVerified: true, checked: { on: '2026-10-29', notes: 'ok' }, installed: '1' }, { name: 'no id' }, null, 5],
      others: [{ id: 'c.d', version: '2' }, { version: 'x' }], busy: 'a.b',
    });
    expect(l.items).toHaveLength(1);
    expect(l.items[0]).toMatchObject({ id: 'a.b', installed: '1', checkedOn: '2026-10-29', checkedNotes: 'ok' });
    expect(l.others).toEqual([{ id: 'c.d', version: '2' }]);
    expect(l.busy).toBe('a.b');
    expect(cleanAddOns(undefined)).toEqual({ items: [], others: [], busy: null });
  });
  it('labels a row in plain words', () => {
    expect(rowLabels(addOn())).toEqual({
      title: 'Why', version: 'Version 1.2.0', licence: 'Licence: MIT', publisher: 'Publisher: Ex (verified)', checked: 'Checked 2026-10-29: clean', installed: '',
    });
    expect(rowLabels(addOn({ publisherVerified: false })).publisher).toBe('Publisher: Ex (not verified)');
    expect(rowLabels(addOn({ installed: '1.2.0' })).installed).toBe('Installed');
    expect(rowLabels(addOn({ installed: '1.0.0' })).installed).toBe('Installed (version 1.0.0)');
  });
  it('explains a failure, and a busy server, in plain words', () => {
    expect(actionError('install', 'Why', new Error('sha mismatch'))).toBe('Could not install Why: sha mismatch');
    expect(actionError('remove', 'Why', new ApiError(500, 'boom'))).toBe('Could not remove Why: boom');
    expect(actionError('remove', 'Why', new ApiError(409, 'Why is needed by Other.'))).toBe('Why is needed by Other.');
  });
});

describe('wording', () => {
  it('never says VS Code or Visual Studio, and says what it is', () => {
    for (const t of [BAR_TEXT, ABOUT_TEXT]) expect(t).not.toMatch(/vs ?code|visual studio/i);
    expect(BAR_TEXT).toBe('Code · runs code-server (free, open-source, MIT, by Coder) · not a Microsoft product');
    expect(ABOUT_TEXT).toContain('It is not a Microsoft product.');
  });
});
