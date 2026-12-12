import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import type { FeatureInfo } from '../types';

// Settings › Features shows the feature's card (what the switch sends) when it is on. The card loads the feature's
// settings first, so the feature must have some (an empty set): without them the page said "couldn't load its settings".
// Draws the real feature list and the real page. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/claude-status/settingsCard.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const { default: Features } = await import('../../panels/Settings/Features');
const { setFeatures } = await import('../state');

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const info = (on: boolean): FeatureInfo => ({ id: 'claude-status', title: 'Is it me or the service?', description: 'x', group: 'sess', edition: 'both', on, switchable: true });
let settingsStatus = 200;
let asked: string[] = [];

beforeEach(() => {
  asked = []; settingsStatus = 200;
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    asked.push(path);
    if (path === '/api/features/claude-status/settings') return settingsStatus === 200 ? json(200, { value: {}, defaults: {} }) : json(settingsStatus, { error: 'Not found' });
    return json(200, { features: [info(true)] });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.skipIf(!reactDevBuild)('Settings › Features › Is it me or the service?', () => {
  it('on: shows its card, saying what is sent, and no complaint about its settings', async () => {
    setFeatures([info(true)]);
    render(createElement(Features));
    expect(await screen.findByTestId('claude-status-settings')).toBeTruthy();
    expect(screen.getByTestId('claude-status-settings').textContent).toContain('status.claude.com');
    expect(screen.queryByText(/couldn't load its settings/)).toBeNull();
    expect(asked).toContain('/api/features/claude-status/settings');
  });

  it('off: no card and nothing asked', async () => {
    setFeatures([info(false)]);
    render(createElement(Features));
    await waitFor(() => expect(screen.getByText('Is it me or the service?')).toBeTruthy());
    expect(screen.queryByTestId('claude-status-settings')).toBeNull();
    expect(asked).not.toContain('/api/features/claude-status/settings');
  });

  it('the page does complain when the settings cannot be read (the card is not drawn then): this is what a feature without settings used to show', async () => {
    settingsStatus = 404;
    setFeatures([info(true)]);
    render(createElement(Features));
    expect(await screen.findByText(/couldn't load its settings/)).toBeTruthy();
    expect(screen.queryByTestId('claude-status-settings')).toBeNull();
  });
});
