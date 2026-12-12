import { Component, Suspense, createElement, type ReactElement, type ReactNode } from 'react';
import { render, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { scan } from './scan';
import type { Run } from './ratchet';

/** How long one window or part may take to stop showing its loading spinner (the big ones load their code on demand). */
export const SETTLE_MS = 20_000;
/** A test's own time limit: the wait above, then the check itself. */
export const TEST_MS = 45_000;

/** Catches a part that throws while drawing, so one broken window can't stop the others being checked. */
class Catch extends Component<{ onError: (e: unknown) => void; children?: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: unknown) { this.props.onError(e); }
  render() { return this.state.failed ? null : this.props.children; }
}

const one = (e: unknown) => String((e as Error)?.message ?? e).split('\n')[0].slice(0, 120);

/** Errors a part throws after it was drawn (from a timer or an answer) arrive as window errors: kept, not left to stop the run. */
const late: string[] = [];
const onWindowError = (e: ErrorEvent) => { e.preventDefault(); late.push(one(e.error ?? e.message)); };
export function listenForLateErrors(): () => void {
  late.length = 0;
  window.addEventListener('error', onWindowError);
  return () => window.removeEventListener('error', onWindowError);
}

/** A part that is still showing its loading spinner is not the part yet: wait for it. */
async function settled(container: Element, ms: number): Promise<boolean> {
  const t0 = Date.now();
  for (;;) {
    await act(async () => { await new Promise((r) => setTimeout(r, 25)); });
    if (!container.querySelector('.fui-Spinner')) return true;
    if (Date.now() - t0 > ms) return false;
  }
}

/** Something a person could see or use: text, or a control, picture or labelled thing. A bare empty wrapper is nothing. */
const hasContent = (root: Element) => (root.textContent ?? '').trim() !== '' || !!root.querySelector('button,input,select,textarea,a,svg,img,canvas,iframe,[role]');

/**
 * Draws one element inside the styling provider, waits for it to load, and runs axe on it. A part that throws while it is
 * drawn, throws afterwards, never stops loading or draws nothing is not checked (and `why` says why): never taken as clean.
 */
export async function drawAndScan(element: ReactElement, settleMs = SETTLE_MS): Promise<Run> {
  let threw: unknown = null;
  const { container } = render(createElement(FluentProvider, { theme: webLightTheme },
    createElement(Catch, { onError: (e) => { threw = e; } }, createElement(Suspense, { fallback: null }, element))));
  const ready = await settled(container, settleMs);
  const provider = container.firstElementChild;
  const why = threw ? `threw while drawing: ${one(threw)}`
    : late.length ? `threw after drawing: ${late[0]}`
      : !ready ? `still loading after ${Math.round(settleMs / 1000)} seconds`
        : !provider || !hasContent(provider) ? 'drew nothing' : '';
  return why ? { checked: false, why, problems: [] } : { checked: true, problems: await scan(container) };
}
