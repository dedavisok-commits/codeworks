import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  DIAGRAM_NAME_RE, KIND_HELP, KIND_LABEL, createDiagram, deleteDiagram, fetchTemplates, freeName, listDiagrams, readDiagram, renameDiagram,
  resetTemplateCache, writeDiagram,
} from './api';

const calls: Array<{ url: string; method: string; body: unknown }> = [];
let respond: (url: string, method: string, body: unknown) => { status?: number; json: unknown } = () => ({ json: {} });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls.length = 0; resetTemplateCache();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const method = init.method ?? 'GET';
    calls.push({ url, method, body });
    const r = respond(url, method, body);
    return json(r.status ?? 200, r.json);
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('names', () => {
  it('uses the server rule', () => {
    for (const ok of ['a', 'My flow', 'a_b-c 2', 'x'.repeat(61)]) expect(DIAGRAM_NAME_RE.test(ok), ok).toBe(true);
    for (const bad of ['', ' a', '-a', 'a/b', 'a.b', 'x'.repeat(62)]) expect(DIAGRAM_NAME_RE.test(bad), bad).toBe(false);
  });
  it('freeName counts up without regard to case', () => {
    expect(freeName([], 'my flowchart')).toBe('my flowchart');
    expect(freeName(['my flowchart'], 'my flowchart')).toBe('my flowchart 2');
    expect(freeName(['My Flowchart', 'my flowchart 2'], 'my flowchart')).toBe('my flowchart 3');
  });
  it('has a label and a help line for every kind', () => {
    expect(Object.keys(KIND_LABEL).sort()).toEqual(['er', 'flowchart', 'other', 'screenflow', 'sequence', 'state']);
    expect(KIND_LABEL.er).toBe('Database layout');
    for (const k of Object.keys(KIND_LABEL) as Array<keyof typeof KIND_LABEL>) expect(KIND_HELP[k].length).toBeGreaterThan(10);
  });
});

describe('routes', () => {
  it('lists, dropping malformed rows and unknown kinds', async () => {
    respond = () => ({ json: { diagrams: [{ name: 'a', path: 'docs/diagrams/a.mmd', kind: 'er', mtime: 5, size: 9 }, { kind: 'er' }, { name: 'b', kind: 'weird', mtime: 'x' }] } });
    const r = await listDiagrams('/srv/www/p q');
    expect(calls[0].url).toBe('/api/diagrams?project=%2Fsrv%2Fwww%2Fp%20q');
    expect(r).toEqual([{ name: 'a', path: 'docs/diagrams/a.mmd', kind: 'er', mtime: 5, size: 9 }, { name: 'b', path: 'docs/diagrams/b.mmd', kind: 'other', mtime: 0, size: 0 }]);
  });
  it('asks for templates once per page', async () => {
    respond = () => ({ json: { templates: [{ id: 'flowchart', kind: 'flowchart', name: 'Flowchart', description: 'd', text: 'flowchart TD' }] } });
    const [a, b] = [await fetchTemplates(), await fetchTemplates()];
    expect(a).toBe(b);
    expect(calls).toHaveLength(1);
  });
  it('forgets a failed templates ask', async () => {
    respond = () => ({ status: 500, json: { error: 'boom' } });
    await expect(fetchTemplates()).rejects.toThrow('boom');
    respond = () => ({ json: { templates: [] } });
    expect(await fetchTemplates()).toEqual([]);
  });
  it('reads a diagram with its layout (bad layout -> null)', async () => {
    respond = () => ({ json: { name: 'a', path: 'docs/diagrams/a.mmd', text: 'flowchart TD', hash: 'h', mtime: 3, layout: { version: 1, nodes: { A: { x: 1, y: 2 }, B: { x: 'no' } } } } });
    const r = await readDiagram('/p', 'a b');
    expect(calls[0].url).toBe('/api/diagrams/read?project=%2Fp&name=a%20b');
    expect(r.layout).toEqual({ version: 1, nodes: { A: { x: 1, y: 2 } } });
    respond = () => ({ json: { text: 't', hash: 'h', layout: { version: 2 } } });
    expect((await readDiagram('/p', 'a')).layout).toBeNull();
  });
  it('writes with PUT and returns hash and mtime', async () => {
    respond = () => ({ json: { ok: true, hash: 'h2', mtime: 7 } });
    const r = await writeDiagram({ project: '/p', name: 'a', text: 'x', baseHash: 'h1' });
    expect(r).toEqual({ ok: true, hash: 'h2', mtime: 7 });
    expect(calls[0]).toMatchObject({ url: '/api/diagrams/write', method: 'PUT', body: { project: '/p', name: 'a', text: 'x', baseHash: 'h1' } });
  });
  it('turns a 409 into { conflict } with what is on disk now', async () => {
    respond = (url) => (url === '/api/diagrams/write'
      ? { status: 409, json: { error: 'Diagram changed on disk', text: 'theirs', hash: 'h3', mtime: 9 } }
      : { json: { name: 'a', text: 'theirs', hash: 'h3', mtime: 9 } });
    const r = await writeDiagram({ project: '/p', name: 'a', text: 'ours', baseHash: 'h1' });
    expect(r).toEqual({ conflict: { text: 'theirs', hash: 'h3', mtime: 9 } });
    expect(calls.map((c) => c.url)).toEqual(['/api/diagrams/write', '/api/diagrams/read?project=%2Fp&name=a']);
  });
  it('lets other write errors through', async () => {
    respond = () => ({ status: 413, json: { error: 'Too big' } });
    await expect(writeDiagram({ project: '/p', name: 'a', text: 'x' })).rejects.toMatchObject({ status: 413, message: 'Too big' });
  });
  it('creates, renames and deletes', async () => {
    respond = (url, method) => {
      if (url === '/api/diagrams/create') return { json: { ok: true, name: 'a', path: 'docs/diagrams/a.mmd', text: 't', hash: 'h' } };
      if (method === 'DELETE') return { json: { ok: true, keptAt: '.codeworks/diagram-trash/a-1.mmd' } };
      return { json: { ok: true } };
    };
    expect(await createDiagram({ project: '/p', name: 'a', template: 'flowchart' })).toEqual({ name: 'a', path: 'docs/diagrams/a.mmd', text: 't', hash: 'h' });
    await renameDiagram({ project: '/p', name: 'a', to: 'b' });
    expect(await deleteDiagram('/p', 'a')).toEqual({ keptAt: '.codeworks/diagram-trash/a-1.mmd' });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /api/diagrams/create', 'POST /api/diagrams/rename', 'DELETE /api/diagrams?project=%2Fp&name=a']);
    expect(calls[1].body).toEqual({ project: '/p', name: 'a', to: 'b' });
  });
  it('create keeps the 409 as an ApiError', async () => {
    respond = () => ({ status: 409, json: { error: 'exists' } });
    await expect(createDiagram({ project: '/p', name: 'a' })).rejects.toMatchObject({ status: 409 });
  });
});
