import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { createElement, type ComponentType } from 'react';
import { PROJECTS, SESSION, SLOT_PROPS, WITH_DATA, answer } from './fixtures';
import { drawAndScan, listenForLateErrors, TEST_MS } from './harness';
import { settle } from './baselineFile';
import type { Found } from './ratchet';

/**
 * Accessibility check of every window and every feature part (Help topic a11y-checks). Each window kind of this
 * edition is drawn in jsdom with small fixed data and run through axe-core (scan.ts); so is each part a feature adds to a slot
 * and each window it adds. What is found is compared with e2e/a11y/baseline.json, a saved list that can only shrink
 * (ratchet.ts): a new problem fails, and so does a problem that is fixed but still in the list.
 *   cd web && NODE_ENV=test npx vitest run src/test/a11y
 * Take the list again after a fix:  cd web && A11Y_BASELINE=update NODE_ENV=test npx vitest run src/test/a11y
 */
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// Which fixture the server answers with: the empty one, or a window's "with data" one while that is being drawn.
const answering = vi.hoisted(() => ({ with: null as ((p: string) => unknown) | null }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => (answering.with ?? answer)(p)) };
});
// The editors need a real browser; the window around them is what is checked.
vi.mock('@monaco-editor/react', () => ({ default: () => null, DiffEditor: () => null }));
vi.mock('../../panels/Files/monaco', () => ({ monaco: {} }));
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
}

const { cleanup } = await import('@testing-library/react');
const { ViewBody } = await import('../../win/views');
const { ALL_VIEWS } = await import('../../win/viewKinds');
const { viewInEdition } = await import('../../win/editionViews');
const { WEB_FEATURES } = await import('../../features/all');
const { useApp } = await import('../../store/app');
const { setFeatures } = await import('../../features/state');

/** The window kinds this edition has (the clean edition has no phone, logcat, builds or clients). */
const kinds = Object.keys(ALL_VIEWS).filter(viewInEdition).sort();
/** Every key this run must have drawn: each window, and a second state for the windows that have one. */
const expected = kinds.flatMap((k) => [`window:${k}`, ...(WITH_DATA[k] ? [`window:${k}:data`] : [])]);

const found: Found = {};
let stopListening = () => undefined as void;
beforeEach(() => {
  stopListening = listenForLateErrors();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: PROJECTS, sessions: [SESSION], activeTmux: null, events: [], loadProjects: async () => undefined } as never);
  // Every feature of this build on, so a window a feature adds is drawn (not its "turned off" note).
  setFeatures(WEB_FEATURES.map((f) => ({ id: f.id, title: f.id, description: '', group: 'add', edition: 'both', on: true, switchable: true })));
});
afterEach(() => { stopListening(); answering.with = null; vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('every window and feature part passes the accessibility check', () => {
  async function window_(key: string, kind: string, data: ((p: string) => unknown) | null) {
    answering.with = data;
    found[key] = await drawAndScan(createElement(ViewBody, { kind: kind as never, session: SESSION, scale: 1, winId: 'w1' }));
  }
  for (const kind of kinds) {
    it(`window ${kind}`, () => window_(`window:${kind}`, kind, null), TEST_MS);
    if (WITH_DATA[kind]) it(`window ${kind}, with something in it`, () => window_(`window:${kind}:data`, kind, WITH_DATA[kind]), TEST_MS);
  }

  // What features add: with none in the build there is nothing here, and a feature added later is held to the list from its first day.
  // One test per feature, each with its own time limit, so the check doesn't slow down past one limit as features are added.
  const keys = new Map<string, number>();
  const unique = (k: string) => { const n = (keys.get(k) ?? 0) + 1; keys.set(k, n); return n === 1 ? k : `${k} #${n}`; };
  for (const f of WEB_FEATURES) {
    it(`feature ${f.id}`, async () => {
      // Is it me or the service? draws its top bar button only while a working session sits on an "API error, retrying" line.
      if (f.id === 'claude-status') useApp.setState({ sessions: [{ ...SESSION, status: 'working' }], stuck: { at: 1, sessions: { S1: [{ kind: 'retrying', text: 'An API error, retrying', since: 1, key: 'retrying:1' }] } } } as never);
      // Line comments on the diff: its banner draws only while comments wait, so one waits (kept in the browser's storage).
      if (f.id === 'diff-comments') localStorage.setItem(`cw-diff-comments:${SESSION.cwd}`, JSON.stringify([{ id: 'c1', path: 'a.txt', side: 'new', line: 2, lineText: 'c', note: 'Rename this', view: 'u', diffHash: 'h', ref: { kind: 'uncommitted', staged: false, at: Date.now() }, at: Date.now() }]));
      for (const e of f.slots ?? []) {
        found[unique(`feature:${f.id}:${e.slot}:${e.label}`)] = await drawAndScan(createElement(e.render as ComponentType<object>, SLOT_PROPS[e.slot]));
      }
      for (const [kind, View] of Object.entries(f.views ?? {})) {
        found[unique(`feature:${f.id}:window:${kind}`)] = await drawAndScan(createElement(View, { session: SESSION, scale: 1, winId: 'w1' }));
      }
      if (f.id === 'claude-status') useApp.setState({ sessions: [SESSION], stuck: null } as never);
      if (f.id === 'diff-comments') localStorage.removeItem(`cw-diff-comments:${SESSION.cwd}`);
    }, TEST_MS);
  }

  afterAll(() => {
    const lines = settle(found, expected);
    expect(lines.join('\n')).toBe('');
  });
});
