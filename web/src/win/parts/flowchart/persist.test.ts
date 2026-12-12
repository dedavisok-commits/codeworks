import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  clearMarks, clearPending, loadMarks, loadPending, loadWinState, saveMarks, savePending, saveWinState,
} from './persist';
import type { Highlights } from './model/types';

const HL: Highlights = {
  nodes: { A: 'added', B: 'changed' }, edges: { 'A->B#0': 'added' },
  removedNodes: [{ id: 'C', label: 'Gone', shape: 'rect' }], removedEdges: [], linesAdded: 3, linesRemoved: 1,
};

beforeEach(() => localStorage.clear());
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

describe('window state', () => {
  it('round-trips under cw-flowchart:<winId>', () => {
    saveWinState('w1', { project: '/srv/www/shop', open: 'login', pane: 'text' });
    expect(JSON.parse(localStorage.getItem('cw-flowchart:w1')!)).toEqual({ project: '/srv/www/shop', open: 'login', pane: 'text' });
    expect(loadWinState('w1')).toEqual({ project: '/srv/www/shop', open: 'login', pane: 'text' });
  });
  it('is null when nothing is stored, the JSON is bad, or the project is missing', () => {
    expect(loadWinState('none')).toBeNull();
    localStorage.setItem('cw-flowchart:bad', '{nope');
    expect(loadWinState('bad')).toBeNull();
    localStorage.setItem('cw-flowchart:arr', '[1]');
    expect(loadWinState('arr')).toBeNull();
    localStorage.setItem('cw-flowchart:np', JSON.stringify({ open: 'x' }));
    expect(loadWinState('np')).toBeNull();
  });
  it('falls back to no open diagram and the picture pane for odd values', () => {
    localStorage.setItem('cw-flowchart:odd', JSON.stringify({ project: '/p', open: 5, pane: 'weird' }));
    expect(loadWinState('odd')).toEqual({ project: '/p', open: null, pane: 'picture' });
  });
});

describe('pending edits', () => {
  it('round-trips and clears under cw-flowchart-pending:<project>:<name>', () => {
    const p = { text: 'flowchart TD\n A-->B', layout: { version: 1 as const, nodes: { A: { x: 1, y: 2 } } }, baseHash: 'h1', at: 123 };
    savePending('/p', 'login', p);
    expect(localStorage.getItem('cw-flowchart-pending:/p:login')).not.toBeNull();
    expect(loadPending('/p', 'login')).toEqual(p);
    clearPending('/p', 'login');
    expect(loadPending('/p', 'login')).toBeNull();
    expect(localStorage.getItem('cw-flowchart-pending:/p:login')).toBeNull();
  });
  it('keeps a missing layout as null, and refuses a record without text or baseHash', () => {
    savePending('/p', 'a', { text: 't', layout: null, baseHash: 'h', at: 1 });
    expect(loadPending('/p', 'a')?.layout).toBeNull();
    localStorage.setItem('cw-flowchart-pending:/p:b', JSON.stringify({ text: 5, baseHash: 'h' }));
    expect(loadPending('/p', 'b')).toBeNull();
    localStorage.setItem('cw-flowchart-pending:/p:c', JSON.stringify({ text: 't' }));
    expect(loadPending('/p', 'c')).toBeNull();
    localStorage.setItem('cw-flowchart-pending:/p:d', 'garbage');
    expect(loadPending('/p', 'd')).toBeNull();
  });
  it('keeps diagrams of different projects apart', () => {
    savePending('/p1', 'x', { text: '1', layout: null, baseHash: 'h', at: 1 });
    savePending('/p2', 'x', { text: '2', layout: null, baseHash: 'h', at: 1 });
    expect(loadPending('/p1', 'x')?.text).toBe('1');
    expect(loadPending('/p2', 'x')?.text).toBe('2');
  });
});

describe('unseen marks', () => {
  it('round-trips and clears under cw-flowchart-marks:<project>:<name>', () => {
    saveMarks('/p', 'login', { highlights: HL, hash: 'h9' });
    expect(localStorage.getItem('cw-flowchart-marks:/p:login')).not.toBeNull();
    expect(loadMarks('/p', 'login')).toEqual({ highlights: HL, hash: 'h9' });
    clearMarks('/p', 'login');
    expect(loadMarks('/p', 'login')).toBeNull();
  });
  it('is null for bad JSON or a record that is not highlights', () => {
    localStorage.setItem('cw-flowchart-marks:/p:a', '{');
    expect(loadMarks('/p', 'a')).toBeNull();
    localStorage.setItem('cw-flowchart-marks:/p:b', JSON.stringify({ hash: 'h' }));
    expect(loadMarks('/p', 'b')).toBeNull();
    localStorage.setItem('cw-flowchart-marks:/p:c', JSON.stringify({ hash: 'h', highlights: { nodes: {} } }));
    expect(loadMarks('/p', 'c')).toBeNull();
  });
  it('fills in the parts of highlights an older save left out', () => {
    localStorage.setItem('cw-flowchart-marks:/p:d', JSON.stringify({ hash: 'h', highlights: { nodes: { A: 'added' }, edges: {} } }));
    expect(loadMarks('/p', 'd')?.highlights).toEqual({ nodes: { A: 'added' }, edges: {}, removedNodes: [], removedEdges: [], linesAdded: 0, linesRemoved: 0 });
  });
});

describe('blocked storage', () => {
  it('never throws when localStorage does', () => {
    const boom = () => { throw new Error('blocked'); };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(boom);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(boom);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(boom);
    expect(() => saveWinState('w', { project: '/p', open: null, pane: 'picture' })).not.toThrow();
    expect(() => savePending('/p', 'a', { text: '', layout: null, baseHash: '', at: 0 })).not.toThrow();
    expect(() => saveMarks('/p', 'a', { highlights: HL, hash: 'h' })).not.toThrow();
    expect(() => { clearPending('/p', 'a'); clearMarks('/p', 'a'); }).not.toThrow();
    expect(loadWinState('w')).toBeNull();
    expect(loadPending('/p', 'a')).toBeNull();
    expect(loadMarks('/p', 'a')).toBeNull();
  });
});
