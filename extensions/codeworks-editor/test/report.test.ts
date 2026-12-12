import { describe, expect, it } from 'vitest';
import { CAPS, cutText } from '../src/core/caps';
import { askRefusal, buildAsk, buildReport, closedReport, HIDDEN_VALUE, inWorkspace, privateReport, selectionRange, UNTITLED, type EditorSnapshot } from '../src/core/report';

const secret = { home: '/home/u', dataDir: '/home/u/.codeworks', realpath: (p: string) => p };
const base = (over: Partial<EditorSnapshot> = {}): EditorSnapshot => ({ window: 'abcdefgh12', seq: 4, changedAt: 1000, folders: ['/w/proj'], focused: true, diagnostics: [], breakpoints: [], ...over });

describe('cutText', () => {
  it('keeps short text and cuts long text', () => {
    expect(cutText('abc', 5)).toEqual({ text: 'abc', cut: false });
    expect(cutText('abcdef', 5)).toEqual({ text: 'abcde', cut: true });
  });
});

describe('buildReport', () => {
  it('has the contract shape', () => {
    const r = buildReport(base({
      file: { path: '/w/proj/a.ts', language: 'typescript', dirty: true, lines: 40, visible: { from: 3, to: 20 } },
      selection: { path: '/w/proj/a.ts', from: { line: 4, col: 1 }, to: { line: 5, col: 3 }, text: 'let x = 1' },
    }), secret);
    expect(r).toEqual({
      v: 1, window: 'abcdefgh12', seq: 4, changedAt: 1000, folders: ['/w/proj'], focused: true,
      file: { path: '/w/proj/a.ts', language: 'typescript', dirty: true, lines: 40, visible: { from: 3, to: 20 } },
      selection: { path: '/w/proj/a.ts', from: { line: 4, col: 1 }, to: { line: 5, col: 3 }, text: 'let x = 1', cut: false },
      diagnostics: { errors: 0, warnings: 0, items: [] },
      breakpoints: [],
    });
  });

  it('caps folders at 10 and the selection at 4000 characters', () => {
    const r = buildReport(base({
      folders: Array.from({ length: 15 }, (_, i) => `/w/p${i}`),
      selection: { path: '/w/p0/a.ts', from: { line: 1, col: 1 }, to: { line: 900, col: 1 }, text: 'x'.repeat(5000) },
    }), secret);
    expect(r.folders).toHaveLength(CAPS.folders);
    expect(r.selection!.text).toHaveLength(4000);
    expect(r.selection!.cut).toBe(true);
  });

  it('leaves out an empty selection', () => {
    const r = buildReport(base({ selection: { path: '/w/proj/a.ts', from: { line: 2, col: 3 }, to: { line: 2, col: 3 }, text: '' } }), secret);
    expect(r.selection).toBeUndefined();
  });

  it('reports untitled documents with no text', () => {
    const r = buildReport(base({
      file: { path: null, language: 'plaintext', dirty: true, lines: 2, visible: { from: 1, to: 2 } },
      selection: { path: null, from: { line: 1, col: 1 }, to: { line: 1, col: 5 }, text: 'abcd' },
    }), secret);
    expect(r.file!.path).toBe(UNTITLED);
    expect(r.selection).toMatchObject({ path: UNTITLED, text: '', cut: false, hidden: true });
  });

  it('never sends the selection text of a secret file', () => {
    for (const p of ['/w/proj/.env', '/w/proj/.env.local', '/w/proj/server.pem', '/w/proj/k.key', '/w/proj/a.p12', '/w/proj/a.pfx', '/w/proj/r.jks', '/w/proj/a.keystore', '/home/u/.ssh/config', '/home/u/.codeworks/editor-token', '/home/u/.config/rclone/rclone.conf', '/x/id_rsa.pub', '/x/id_ed25519', '/x/id_ecdsa']) {
      const r = buildReport(base({ selection: { path: p, from: { line: 1, col: 1 }, to: { line: 1, col: 9 }, text: 'SECRET=hunter2' } }), secret);
      expect(r.selection!.text, p).toBe('');
      expect(r.selection!.hidden, p).toBe(true);
    }
  });

  it('caps the stop: stack 20, locals 30, value 200, and hides values in a secret file', () => {
    const stopped = {
      reason: 'breakpoint', thread: 1, at: { path: '/w/proj/a.ts', line: 3, col: 2 },
      stack: Array.from({ length: 30 }, (_, i) => ({ name: `f${i}`, path: '/w/proj/a.ts', line: i + 1 })),
      locals: Array.from({ length: 40 }, (_, i) => ({ name: `v${i}`, value: 'y'.repeat(300), type: 'string' })),
    };
    const r = buildReport(base({ debug: { name: 'Run', type: 'node', stopped } }), secret);
    expect(r.debug!.stopped!.stack).toHaveLength(20);
    expect(r.debug!.stopped!.locals).toHaveLength(30);
    expect(r.debug!.stopped!.locals[0].value).toHaveLength(200);
    const hidden = buildReport(base({ debug: { name: 'Run', type: 'node', stopped: { ...stopped, at: { path: '/w/proj/.env', line: 1, col: 1 } } } }), secret);
    expect(hidden.debug!.stopped!.locals.every((l) => l.value === HIDDEN_VALUE)).toBe(true);
  });

  it('diagnostics: workspace files only, errors first, at most 100, messages cut at 300', () => {
    const diags: EditorSnapshot['diagnostics'] = [
      { path: '/elsewhere/x.ts', line: 1, col: 1, severity: 'error', message: 'outside' },
      { path: null, line: 1, col: 1, severity: 'error', message: 'untitled' },
      ...Array.from({ length: 80 }, (_, i) => ({ path: '/w/proj/b.ts', line: i + 1, col: 1, severity: 'warning' as const, message: 'w' })),
      ...Array.from({ length: 70 }, (_, i) => ({ path: '/w/proj/a.ts', line: 70 - i, col: 1, severity: 'error' as const, message: 'e'.repeat(400), source: 'ts', code: '2322' })),
    ];
    const r = buildReport(base({ diagnostics: diags }), secret);
    expect(r.diagnostics.errors).toBe(70);
    expect(r.diagnostics.warnings).toBe(80);
    expect(r.diagnostics.items).toHaveLength(100);
    expect(r.diagnostics.items.slice(0, 70).every((d) => d.severity === 'error')).toBe(true);
    expect(r.diagnostics.items[0]).toMatchObject({ line: 1, source: 'ts', code: '2322' });
    expect(r.diagnostics.items[0].message).toHaveLength(300);
    expect(r.diagnostics.items.some((d) => d.path === '/elsewhere/x.ts' || d.path === UNTITLED)).toBe(false);
  });

  it('inWorkspace does not match a sibling folder with the same prefix', () => {
    expect(inWorkspace('/w/proj/a.ts', ['/w/proj'])).toBe(true);
    expect(inWorkspace('/w/project2/a.ts', ['/w/proj'])).toBe(false);
    expect(inWorkspace('relative/a.ts', ['/w/proj'])).toBe(false);
  });

  it('breakpoints: at most 100, source and function kinds, texts cut', () => {
    const r = buildReport(base({
      breakpoints: [
        { fn: 'main', enabled: true },
        { path: '/w/proj/a.ts', line: 5, enabled: false, condition: 'c'.repeat(500), hit: '3', log: 'x={x}' },
        ...Array.from({ length: 120 }, (_, i) => ({ path: '/w/proj/a.ts', line: i + 1, enabled: true })),
      ],
    }), secret);
    expect(r.breakpoints).toHaveLength(100);
    expect(r.breakpoints[0]).toEqual({ fn: 'main', enabled: true });
    expect(r.breakpoints[1]).toMatchObject({ path: '/w/proj/a.ts', line: 5, enabled: false, hit: '3', log: 'x={x}' });
    expect(r.breakpoints[1].condition).toHaveLength(300);
  });

  it('a closed report says closed and nothing else', () => {
    expect(closedReport('abcdefgh12', 7, 1000, ['/w/proj'])).toEqual({ v: 1, window: 'abcdefgh12', seq: 7, changedAt: 1000, folders: ['/w/proj'], focused: false, closed: true, diagnostics: { errors: 0, warnings: 0, items: [] }, breakpoints: [] });
  });

  it('a private report (sharing off) says only which folders the window has', () => {
    expect(privateReport('abcdefgh12', 2, 1000, ['/w/proj'], true)).toEqual({ v: 1, window: 'abcdefgh12', seq: 2, changedAt: 1000, folders: ['/w/proj'], focused: true, shared: false, diagnostics: { errors: 0, warnings: 0, items: [] }, breakpoints: [] });
  });

  it('selectionRange: a whole-line selection ends on its last line', () => {
    const len = (n: number) => [20, 22, 13][n] ?? 0;
    expect(selectionRange({ line: 0, character: 0 }, { line: 2, character: 0 }, len)).toEqual({ from: { line: 1, col: 1 }, to: { line: 2, col: 23 } });
    expect(selectionRange({ line: 0, character: 4 }, { line: 2, character: 5 }, len)).toEqual({ from: { line: 1, col: 5 }, to: { line: 3, col: 6 } });
    // On one line, an end at column 1 stays.
    expect(selectionRange({ line: 1, character: 0 }, { line: 1, character: 0 }, len)).toEqual({ from: { line: 2, col: 1 }, to: { line: 2, col: 1 } });
  });

  it('the report stays well under the server cap at every limit', () => {
    const big = 'z'.repeat(10_000);
    const r = buildReport(base({
      folders: Array.from({ length: 20 }, (_, i) => `/w/p${i}`),
      selection: { path: '/w/p0/a', from: { line: 1, col: 1 }, to: { line: 2, col: 1 }, text: big },
      diagnostics: Array.from({ length: 500 }, () => ({ path: '/w/p0/a', line: 1, col: 1, severity: 'error' as const, message: big, source: big, code: big })),
      breakpoints: Array.from({ length: 500 }, () => ({ path: '/w/p0/a', line: 1, enabled: true, condition: big, hit: big, log: big })),
      debug: { name: big, type: big, stopped: { reason: big, text: big, thread: 1, stack: Array.from({ length: 100 }, () => ({ name: big, line: 1 })), locals: Array.from({ length: 100 }, () => ({ name: big, value: big, type: big })) } },
    }), secret);
    expect(JSON.stringify(r).length).toBeLessThan(256 * 1024);
  });
});

describe('buildAsk', () => {
  const sel = { path: '/w/proj/a.ts', from: { line: 2, col: 1 }, to: { line: 3, col: 4 }, text: 'q'.repeat(5000) };
  it('builds the contract body with the text cut at 3000 and the question at 1000', () => {
    const r = buildAsk('abcdefgh12', ['/w/proj'], '  ' + 'w'.repeat(2000), sel, secret);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Object.keys(r.body).sort()).toEqual(['folders', 'question', 'selection', 'v', 'window']);
    expect(r.body.question).toHaveLength(1000);
    expect(r.body.selection).toMatchObject({ path: '/w/proj/a.ts', from: { line: 2, col: 1 }, to: { line: 3, col: 4 }, cut: true });
    expect(r.body.selection.text).toHaveLength(3000);
  });
  it('refuses untitled documents, secret files and empty text', () => {
    expect(askRefusal(null, secret)).toMatch(/Save the file/);
    expect(askRefusal('/w/proj/.env', secret)).toMatch(/keys or passwords/);
    expect(askRefusal('/w/proj/a.ts', secret)).toBeNull();
    expect(buildAsk('abcdefgh12', [], '', { ...sel, path: '/w/proj/id_rsa' }, secret).ok).toBe(false);
    expect(buildAsk('abcdefgh12', [], '', { ...sel, text: '' }, secret).ok).toBe(false);
  });
});
