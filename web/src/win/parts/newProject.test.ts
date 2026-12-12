import { describe, it, expect, afterEach } from 'vitest';
import { previewClaudeMd, NAME_RE, MODES, createBlocker, draftProblem, appendDictation, toEntries, newMemoryDraft, type Section, type MemoryDraft } from './NewProjectDialog';
import { hasSection, startState, lockedReason, readDraft, writeDraft, draftKey } from './RulesMemory';
import { previewAndroidClaudeMd } from './newAndroidApp';
import { withPointer } from './rulesPointer';

const S: Section[] = [
  { id: 'rule', title: 'HARD RULE', text: '## HARD RULE\n\nNever.\n', required: true },
  { id: 'style', title: 'Working style', text: '## Working style\n\n- Verify.\n', required: false },
];

describe('New project', () => {
  it('the preview is the file as the server writes it: required always, others when ticked, notes last', () => {
    expect(previewClaudeMd('parts', S, [], '')).toBe('# parts\n\n## HARD RULE\n\nNever.\n');
    expect(previewClaudeMd('parts', S, ['style'], ' Notes. ')).toBe('# parts\n\n## HARD RULE\n\nNever.\n\n## Working style\n\n- Verify.\n\n## Project notes\n\nNotes.\n');
    expect(previewClaudeMd('', S, [], '')).toMatch(/^# <name>/);
  });
  it("the rules index's pointer block goes right after the title, as the server puts it; none without one", () => {
    const block = '<!-- idxbox:pointer:start -->\nRules live in the index.\n<!-- idxbox:pointer:end -->';
    expect(previewClaudeMd('parts', S, ['style'], 'N.', block)).toBe(`# parts\n\n${block}\n\n## HARD RULE\n\nNever.\n\n## Working style\n\n- Verify.\n\n## Project notes\n\nN.\n`);
    expect(previewClaudeMd('parts', [], [], '', block)).toBe(`# parts\n\n${block}\n`);
    expect(previewClaudeMd('parts', [], [], '', null)).toBe('# parts\n');
    expect(previewAndroidClaudeMd('parts', [], [], '', '## This app\n\n- x', block)).toBe(`# parts\n\n${block}\n\n## This app\n\n- x\n`);
    expect(withPointer('No title.\n', block)).toBe(`${block}\n\nNo title.\n`);
  });
  it('folder names: letters, numbers, dots, dashes, underscores; never a path or hidden folder', () => {
    for (const ok of ['parts', 'parts-app', 'a.b_c', '9lives']) expect(NAME_RE.test(ok)).toBe(true);
    for (const bad of ['', '.hidden', '../x', 'a/b', 'has space', '-dash']) expect(NAME_RE.test(bad)).toBe(false);
  });
  it('a section counts as present when its heading line is in the text', () => {
    expect(hasSection('# x\n\n## HARD RULE\n\nNever.\n', S[0])).toBe(true);
    expect(hasSection('# x\n\nsee HARD RULE\n', S[0])).toBe(false);
  });
});

const entry = (over: Partial<MemoryDraft> = {}): MemoryDraft => ({ name: 'Billing', description: '', type: 'project', body: 'Monthly.', ...over });

describe('New project: why Create is disabled, modes, memory drafts', () => {
  const ok = { loaded: true, roots: ['/srv/www'], root: '/srv/www', name: 'parts', memories: [] as MemoryDraft[] };
  it('says what is missing (#16), and nothing while the template loads or when all is ready', () => {
    expect(createBlocker(ok)).toBe('');
    expect(createBlocker({ ...ok, loaded: false })).toBe('');
    expect(createBlocker({ ...ok, roots: [], root: '' })).toMatch(/Settings › Project roots/);
    expect(createBlocker({ ...ok, name: ' ' })).toBe('Type a folder name.');
    expect(createBlocker({ ...ok, name: '../x' })).toBe('Fix the folder name.');
    expect(createBlocker({ ...ok, memories: [entry(), entry({ name: '', body: '' })] })).toBe('Memory entry 2 needs a title and text, or remove it.');
    expect(createBlocker({ ...ok, memories: [entry({ body: ' ' })] })).toBe('Memory entry 1 needs some text.');
    expect(draftProblem(entry({ name: '' }))).toBe('needs a title');
    expect(draftProblem(entry())).toBe('');
  });
  it('Bypass is in the mode list, so a Bypass default shows as picked (#14)', () => {
    expect(MODES.map((m) => m.id)).toContain('bypassPermissions');
  });
  it('dictation appends to what the entry says now, in the row it came from (#13)', () => {
    const a = { ...newMemoryDraft(), body: 'typed meanwhile' };
    const b = newMemoryDraft();
    expect(a.id).not.toBe(b.id);
    const out = appendDictation([b, a], (x) => x.id === a.id, 'and dictated');
    expect(out[1].body).toBe('typed meanwhile and dictated');
    expect(out[0]).toBe(b);
    expect(appendDictation([b], () => true, 'hi')[0].body).toBe('hi');
  });
  it('the row id never goes to the server', () => {
    expect(toEntries([{ ...entry(), id: 'm1' }])).toEqual([{ name: 'Billing', description: '', type: 'project', body: 'Monthly.' }]);
  });
});

describe('Rules & memory: drafts and conflicts', () => {
  afterEach(() => { try { localStorage.clear(); } catch { /* none */ } });
  const disk = { state: 'ok', text: '# x\n', hash: 'h1' };
  it('no draft, or a draft equal to the file: the file (#9)', () => {
    expect(startState(disk, null)).toEqual({ text: '# x\n', base: 'h1', conflict: null });
    expect(startState(disk, { text: '# x\n', base: 'h0' })).toEqual({ text: '# x\n', base: 'h1', conflict: null });
  });
  it('a draft on the same version comes back as unsaved text (#9)', () => {
    expect(startState(disk, { text: '# x\nmine\n', base: 'h1' })).toEqual({ text: '# x\nmine\n', base: 'h1', conflict: null });
  });
  it('a draft on an older version opens as a conflict, never over either text (#7, #9)', () => {
    expect(startState(disk, { text: 'mine', base: 'h0' })).toEqual({ text: 'mine', base: 'h0', conflict: disk });
  });
  it('a file that is there but cannot be shown is locked with the reason', () => {
    expect(lockedReason({ state: 'not-a-file', text: null, hash: null, error: 'CLAUDE.md is a link.' })).toBe('CLAUDE.md is a link.');
    expect(lockedReason({ state: 'too-large', text: null, hash: null })).toMatch(/too-large/);
    expect(lockedReason({ state: 'missing', text: null, hash: null })).toBe('');
    expect(lockedReason({ text: null, hash: null })).toBe('');
    expect(lockedReason(disk)).toBe('');
    expect(startState({ state: 'unreadable', text: null, hash: null, error: 'x' }, { text: 'mine', base: 'h1' })).toEqual({ text: 'mine', base: null, conflict: null });
  });
  it('drafts are kept per project and cleared with null; bad stored data reads as none', () => {
    writeDraft('/srv/www/a', { text: 't', base: 'h' });
    expect(readDraft('/srv/www/a')).toEqual({ text: 't', base: 'h' });
    expect(readDraft('/srv/www/b')).toBeNull();
    writeDraft('/srv/www/a', null);
    expect(readDraft('/srv/www/a')).toBeNull();
    localStorage.setItem(draftKey('/srv/www/c'), '{oops');
    expect(readDraft('/srv/www/c')).toBeNull();
  });
});
