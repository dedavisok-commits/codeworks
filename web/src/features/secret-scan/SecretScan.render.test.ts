import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import SecretScan from './SecretScan';
import { blockedLine, buttonLabel, cleanScanStatus, cleanTracked } from './text';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import type { SessionView } from '../../lib/types';
import { scan } from '../../test/a11y/scan';

// The Secret scan button and its list in the Error inbox. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/secret-scan/SecretScan.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';
const FP = '0123456789ab';
const blocked = (x: Record<string, unknown> = {}) => ({ fingerprint: FP, rule: 'google-api-key', title: 'a Google API key', file: 'src/config.php', line: 3, action: 'commit', at: Date.now() - 60_000, ...x });

describe('the words', () => {
  it('reads replies field by field and drops what is not a fingerprint', () => {
    expect(cleanScanStatus(null)).toBeNull();
    expect(cleanScanStatus({ sandbox: true })).toBeNull();
    const s = cleanScanStatus({ project: '/p', sandbox: 'yes', recent: [blocked(), blocked({ fingerprint: 'nope' }), 5], allowed: [{ fingerprint: FP, rule: 'x', file: 'f', at: 1 }, { fingerprint: 3 }] });
    expect(s).toMatchObject({ project: '/p', sandbox: false });
    expect(s!.recent).toHaveLength(1);
    expect(s!.allowed).toHaveLength(1);
    expect(cleanTracked({ readable: true, files: ['.env', 5] })).toEqual({ readable: true, files: ['.env'], total: 1 });
    expect(cleanTracked({ readable: true, files: ['.env'], total: 35 })).toEqual({ readable: true, files: ['.env'], total: 35 });
    expect(cleanTracked(null)).toEqual({ readable: false, files: [], total: 0 });
  });
  it('says each finding and the button with a count', () => {
    expect(blockedLine(blocked() as never)).toBe('a Google API key in src/config.php, line 3');
    expect(buttonLabel(null)).toBe('Secret scan');
    expect(buttonLabel({ project: '/p', sandbox: true, recent: [blocked() as never], allowed: [] })).toBe('Secret scan (1)');
  });
  it('is drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'secret-scan', title: 'Secret scan on the way out', description: '', group: 'safety', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'errors.button')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'errors.button')).toHaveLength(0);
  });
});

describe.skipIf(!reactDevBuild)('SecretScan', () => {
  let calls: Array<{ url: string; method: string; body?: string }> = [];
  let status: Record<string, unknown> = {};
  let refuse = '';
  let statusDown = '';
  let trackedReply: Record<string, unknown> = {};
  const json = (v: unknown, code = 200) => new Response(JSON.stringify(v), { status: code, headers: { 'content-type': 'application/json' } });
  beforeEach(() => {
    calls = [];
    refuse = '';
    statusDown = '';
    trackedReply = { readable: true, files: ['.env'], total: 1 };
    status = { project: '/srv/p/demo', sandbox: true, recent: [blocked()], allowed: [] };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined });
      if (url.startsWith('/api/secret-scan/status')) return statusDown ? json({ error: statusDown }, 500) : json(status);
      if (url.startsWith('/api/secret-scan/tracked')) return json(trackedReply);
      if (url === '/api/secret-scan/allow') {
        if (refuse) return json({ error: refuse }, 400);
        status = { ...status, recent: [], allowed: [{ fingerprint: FP, rule: 'google-api-key', file: 'src/config.php', at: Date.now() }] };
        return json({ ok: true });
      }
      return json({});
    }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
  const session = { id: 'S1', tmux: 'cw-demo-1', status: 'idle', cwd: '/srv/p/demo' } as unknown as SessionView;
  const show = (project: string | null = '/srv/p/demo') => render(createElement(SecretScan, { session, project }));

  it('lists what was stopped, with its fingerprint and no value, and the key files git tracks', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId('secret-scan-open').textContent).toBe('Secret scan (1)'));
    fireEvent.click(screen.getByTestId('secret-scan-open'));
    await waitFor(() => screen.getByTestId(`blocked-${FP}`));
    expect(screen.getByTestId(`blocked-${FP}`).textContent).toMatch(/a Google API key in src\/config\.php, line 3.*Fingerprint: 0123456789ab/);
    await waitFor(() => screen.getByTestId('secret-scan-tracked'));
    expect(screen.getByTestId('secret-scan-tracked').textContent).toMatch(/\.env/);
    expect(await scan(document.body)).toEqual([]);
  });

  it('says how many more key files git tracks than the list shows', async () => {
    trackedReply = { readable: true, files: Array.from({ length: 20 }, (_, i) => `app${i}/.env`), total: 35 };
    show();
    fireEvent.click(screen.getByTestId('secret-scan-open'));
    await waitFor(() => screen.getByTestId('secret-scan-tracked'));
    expect(screen.getByTestId('secret-scan-tracked').textContent).toMatch(/and 15 more/);
  });

  it('allows a finding only after its fingerprint is typed exactly, then shows it as allowed', async () => {
    show();
    await waitFor(() => expect(screen.getByTestId('secret-scan-open').textContent).toBe('Secret scan (1)'));
    fireEvent.click(screen.getByTestId('secret-scan-open'));
    await waitFor(() => screen.getByTestId(`allow-${FP}`));
    const button = screen.getByTestId(`allow-${FP}`) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const input = screen.getByLabelText(`Type ${FP} to allow this finding`);
    fireEvent.change(input, { target: { value: '0123456789ac' } });
    expect(button.disabled).toBe(true);
    fireEvent.change(input, { target: { value: FP } });
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => screen.getByTestId('secret-scan-allowed'));
    const post = calls.find((c) => c.url === '/api/secret-scan/allow')!;
    expect(post.method).toBe('POST');
    expect(JSON.parse(post.body!)).toEqual({ project: '/srv/p/demo', fingerprint: FP, typed: FP });
  });

  it('says why when the list could not be read, in place of a bare heading', async () => {
    statusDown = 'The list could not be read just now.';
    show();
    fireEvent.click(screen.getByTestId('secret-scan-open'));
    await waitFor(() => expect(screen.getByTestId('secret-scan-unread').textContent).toMatch(/could not load what the scan stopped.*The list could not be read just now\./));
    expect(screen.getByTestId('secret-scan-body').textContent).not.toMatch(/Stopped lately/);
  });

  it('shows a refusal, a missing sandbox, and has nothing to open without a project', async () => {
    status = { ...status, sandbox: false };
    refuse = 'Only the owner can allow a finding.';
    show();
    await waitFor(() => expect(screen.getByTestId('secret-scan-open').textContent).toBe('Secret scan (1)'));
    fireEvent.click(screen.getByTestId('secret-scan-open'));
    await waitFor(() => screen.getByRole('alert'));
    expect(screen.getByRole('alert').textContent).toMatch(/bubblewrap\) is not installed/);
    fireEvent.change(screen.getByLabelText(`Type ${FP} to allow this finding`), { target: { value: FP } });
    fireEvent.click(screen.getByTestId(`allow-${FP}`));
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/^Only the owner can allow/));
    cleanup();
    show(null);
    expect((screen.getByTestId('secret-scan-open') as HTMLButtonElement).disabled).toBe(true);
  });
});
