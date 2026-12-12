import { describe, it, expect, afterEach } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import AlertButton from './AlertButton';
import { clearAlert, clearAlertsFrom, raiseAlert, useAlertStore } from '../lib/alerts';

// The top bar's shared alert button: nothing until a feature raises an alert. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/components/AlertButton.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const show = (source?: string) => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(AlertButton, source ? { source } : {})));
const button = () => screen.queryByTestId('alert-button');

afterEach(() => { cleanup(); useAlertStore.setState({ alerts: [] }); });

describe('alerts store', () => {
  it('raises, replaces by key, and clears one or a feature\'s all', () => {
    raiseAlert({ key: 'a:1', source: 'a', text: 'one' });
    raiseAlert({ key: 'a:2', source: 'a', text: 'two' });
    raiseAlert({ key: 'b:1', source: 'b', text: 'three' });
    raiseAlert({ key: 'a:1', source: 'a', text: 'one again' });
    expect(useAlertStore.getState().alerts.map((x) => x.text)).toEqual(['one again', 'two', 'three']);
    clearAlert('a:2');
    expect(useAlertStore.getState().alerts.map((x) => x.key)).toEqual(['a:1', 'b:1']);
    clearAlertsFrom('a');
    expect(useAlertStore.getState().alerts.map((x) => x.key)).toEqual(['b:1']);
  });
  it('raising the same alert again changes nothing (no redraw)', () => {
    raiseAlert({ key: 'a:1', source: 'a', text: 'one' });
    const before = useAlertStore.getState().alerts;
    raiseAlert({ key: 'a:1', source: 'a', text: 'one' });
    expect(useAlertStore.getState().alerts).toBe(before);
    clearAlert('nope');
    expect(useAlertStore.getState().alerts).toBe(before);
  });
});

describe('alerts store: re-raising', () => {
  it('keeps the newest onOpen, and takes a changed openLabel or source', () => {
    const calls: string[] = [];
    raiseAlert({ key: 'a:1', source: 'a', text: 'one', onOpen: () => calls.push('old') });
    const before = useAlertStore.getState().alerts;
    raiseAlert({ key: 'a:1', source: 'a', text: 'one', onOpen: () => calls.push('new') });
    expect(useAlertStore.getState().alerts).toBe(before); // nothing to redraw
    useAlertStore.getState().alerts[0].onOpen?.();
    expect(calls).toEqual(['new']);
    raiseAlert({ key: 'a:1', source: 'a', text: 'one', openLabel: 'Look' });
    expect(useAlertStore.getState().alerts[0].openLabel).toBe('Look');
    expect(useAlertStore.getState().alerts[0].onOpen).toBeUndefined();
    raiseAlert({ key: 'a:1', source: 'b', text: 'one', openLabel: 'Look' });
    expect(useAlertStore.getState().alerts[0].source).toBe('b');
  });
});

describe.skipIf(!reactDevBuild)('AlertButton', () => {
  it('draws nothing until an alert is raised, and nothing again once it is cleared', () => {
    const { container } = show();
    expect(button()).toBeNull();
    expect(container.textContent).toBe('');
    act(() => raiseAlert({ key: 'h:mem', source: 'h', text: 'Memory is nearly full' }));
    expect(button()).not.toBeNull();
    expect(button()!.textContent).toBe('Memory is nearly full');
    expect(button()!.getAttribute('aria-label')).toBe('Alert: Memory is nearly full');
    act(() => clearAlert('h:mem'));
    expect(button()).toBeNull();
  });
  it('flashes red for an error and is steady for a warning, and counts more', () => {
    show();
    act(() => raiseAlert({ key: 'h:a', source: 'h', text: 'Slow', level: 'warn' }));
    expect(button()!.className).not.toContain('cw-flash-red');
    act(() => raiseAlert({ key: 'h:b', source: 'h', text: 'Down' }));
    expect(button()!.className).toContain('cw-flash-red');
    expect(button()!.textContent).toBe('Down + 1 more');
    expect(button()!.getAttribute('aria-label')).toBe('2 alerts: Down + 1 more');
  });
  it('shows only its own feature\'s alerts when given a source', () => {
    show('mine');
    act(() => raiseAlert({ key: 'other:1', source: 'other', text: 'Not mine' }));
    expect(button()).toBeNull();
    act(() => raiseAlert({ key: 'mine:1', source: 'mine', text: 'Mine' }));
    expect(button()!.textContent).toBe('Mine');
  });
  it('lists the alerts with Open and Dismiss, which do only what they say', () => {
    const opened: string[] = [];
    show();
    act(() => raiseAlert({ key: 'h:1', source: 'h', text: 'Site down', detail: 'It has not answered for 10 minutes.', onOpen: () => { opened.push('h:1'); }, openLabel: 'See the site', dismissible: true }));
    fireEvent.click(button()!);
    expect(screen.getByTestId('alert-list').textContent).toContain('It has not answered for 10 minutes.');
    fireEvent.click(screen.getByText('See the site'));
    expect(opened).toEqual(['h:1']);
    expect(button()).not.toBeNull(); // Open does not clear it
    fireEvent.click(button()!);
    fireEvent.click(screen.getByText('Dismiss'));
    expect(button()).toBeNull();
  });
  it('closes its list with the last alert, so the next alert does not open it by itself', () => {
    show();
    act(() => raiseAlert({ key: 'h:1', source: 'h', text: 'First' }));
    fireEvent.click(button()!);
    expect(screen.queryByTestId('alert-list')).not.toBeNull();
    act(() => clearAlert('h:1'));
    expect(button()).toBeNull();
    act(() => raiseAlert({ key: 'h:2', source: 'h', text: 'Second' }));
    expect(button()).not.toBeNull();
    expect(screen.queryByTestId('alert-list')).toBeNull();
  });
});
