import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readBaseline, settle, writeBaseline } from './baselineFile';
import type { Found, Run } from './ratchet';

// What a check run does with the saved list, on a file of its own (the real list is never touched here).
const ok = (...problems: string[]): Run => ({ checked: true, problems });
let dir = '';
beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a11y-')); });
const fileWith = (name: string, entries?: Record<string, string[]>, axe = '4.0.0') => {
  const f = path.join(dir, name);
  if (entries) writeBaseline({ version: 2, axe, entries }, f);
  return f;
};
const opts = (file: string, mode = '', axeVersion = '4.0.0') => ({ file, mode, axeVersion, clean: false });
const all = ['window:a', 'window:b'];
const found = (a: string[], b: string[] = []): Found => ({ 'window:a': ok(...a), 'window:b': ok(...b) });

describe('settle: a normal run', () => {
  it('passes on a list in step, and fails on a new problem, naming it', () => {
    const f = fileWith('n1.json', { 'window:a': ['p1'] });
    expect(settle(found(['p1']), all, opts(f))).toEqual([]);
    const lines = settle(found(['p1'], ['p2']), all, opts(f));
    expect(lines.join('\n')).toMatch(/window:b: p2/);
    expect(readBaseline(f)?.entries).toEqual({ 'window:a': ['p1'] }); // a normal run never writes
  });
  it('passes for a new thing with no problems, and for a listed window that is gone', () => {
    const f = fileWith('n2.json', { 'window:a': ['p1'], 'window:gone': ['q'] });
    expect(settle({ ...found(['p1']), 'window:new': ok() }, [...all, 'window:new'], opts(f))).toEqual([]);
  });
  it('fails on a filtered run (a window not drawn), with a plain line', () => {
    const f = fileWith('n3.json', {});
    expect(settle({ 'window:a': ok() }, all, opts(f)).join('\n')).toMatch(/window:b/);
  });
  it('fails when the axe version is not the one the list was taken with', () => {
    const f = fileWith('n4.json', {}, '3.9.0');
    expect(settle(found([]), all, opts(f)).join('\n')).toMatch(/re-take it/);
  });
  it('fails when there is no list', () => {
    expect(settle(found([]), all, opts(path.join(dir, 'none.json'))).join('\n')).toMatch(/A11Y_BASELINE=init/);
  });
});

describe('settle: update, init and retake', () => {
  it('update shrinks the list, writes it whole, and leaves no temporary file behind', () => {
    const f = fileWith('u1.json', { 'window:a': ['p1', 'p2'], 'window:b': ['x'] });
    expect(settle(found(['p1']), all, opts(f, 'update'))).toEqual([]);
    expect(readBaseline(f)?.entries).toEqual({ 'window:a': ['p1'] });
    expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });
  it('update refuses a new problem, a new thing\'s included, and leaves the file as it was', () => {
    const f = fileWith('u2.json', { 'window:a': ['p1'] });
    expect(settle(found(['p1', 'p2']), all, opts(f, 'update')).join('\n')).toMatch(/can only shrink/);
    expect(settle({ ...found(['p1']), 'window:n': ok('z') }, [...all, 'window:n'], opts(f, 'update')).join('\n')).toMatch(/window:n/);
    expect(readBaseline(f)?.entries).toEqual({ 'window:a': ['p1'] });
  });
  it('update refuses when a window was not drawn (a filtered run), so it can never write from half a run', () => {
    const f = fileWith('u3.json', { 'window:a': ['p1'], 'window:b': ['x'] });
    expect(settle({ 'window:a': ok('p1') }, all, opts(f, 'update')).join('\n')).toMatch(/window:b was not drawn/);
    expect(readBaseline(f)?.entries['window:b']).toEqual(['x']);
  });
  it('update refuses to add a problem to a part of the list that is empty (a feature, while windows are saved)', () => {
    const f = fileWith('u4.json', { 'window:a': ['p1'] });
    expect(settle({ ...found(['p1']), 'feature:f:slot:Label': ok('new') }, all, opts(f, 'update')).join('\n')).toMatch(/feature:f:slot:Label/);
  });
  it('init works only with no file, and then takes the problems found', () => {
    const f = fileWith('i1.json');
    expect(settle(found(['p1']), all, opts(f, 'init', '4.2.0'))).toEqual([]);
    expect(readBaseline(f)).toEqual({ version: 2, axe: '4.2.0', entries: { 'window:a': ['p1'] } });
    expect(settle(found(['p1', 'p2']), all, opts(f, 'init', '4.2.0')).join('\n')).toMatch(/already/);
    expect(readBaseline(f)?.entries).toEqual({ 'window:a': ['p1'] });
  });
  it('update refuses with no file', () => {
    expect(settle(found([]), all, opts(path.join(dir, 'none2.json'), 'update')).join('\n')).toMatch(/A11Y_BASELINE=init/);
  });
  it('retake works only when the axe version changed, and then starts the list again', () => {
    const f = fileWith('r1.json', { 'window:a': ['p1'] }, '4.0.0');
    expect(settle(found(['p1']), all, opts(f, 'retake', '4.0.0')).join('\n')).toMatch(/only for a new axe-core version/);
    expect(settle(found(['p1', 'newrule']), all, opts(f, 'retake', '4.1.0'))).toEqual([]);
    expect(readBaseline(f)).toEqual({ version: 2, axe: '4.1.0', entries: { 'window:a': ['newrule', 'p1'] } });
  });
  it('every mode that writes refuses in the clean edition, and an unknown mode is refused', () => {
    const f = fileWith('c1.json', { 'window:a': ['p1'] });
    for (const mode of ['update', 'init', 'retake']) expect(settle(found(['p1']), all, { ...opts(f, mode), clean: true }).join('\n')).toMatch(/the clean edition never does/);
    expect(settle(found(['p1']), all, opts(f, 'wipe')).join('\n')).toMatch(/not one of/);
    expect(readBaseline(f)?.entries).toEqual({ 'window:a': ['p1'] });
  });
});
