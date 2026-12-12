import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { setSwitches } from '../../test/switches';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/AndroidBadge.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const went: unknown[] = [];
const ensured: string[] = [];
vi.mock('../nav', () => ({ go: (r: unknown) => went.push(r) }));
vi.mock('../pages/Workbook', () => ({ ensureWindow: (v: string) => ensured.push(v) }));

const { default: AndroidBadge } = await import('./AndroidBadge');
const { useApp } = await import('../../store/app');
const { useStillOn } = await import('./AndroidBadge');
const { useAndroidShared } = await import('./android');
const { useWorkbook } = await import('../workbook');
const view = () => createElement(FluentProvider, { theme: webLightTheme }, createElement(AndroidBadge));

afterEach(() => { cleanup(); useStillOn.setState({ still: null }); went.length = 0; ensured.length = 0; });

beforeEach(() => setSwitches()); // Android tools on, as on the home edition's first start

describe.skipIf(!reactDevBuild)('Debugging ON badge', () => {
  it('shows nothing while Android tools is switched off, even with a daily phone connected', () => {
    setSwitches([]);
    useApp.setState({ android: { devices: [{ serial: 'DEMO1234567', state: 'device', model: 'Demo_Phone_9', wireless: false }], at: 1 } }); // a USB phone
    render(view());
    expect(screen.queryByTestId('android-badge')).toBeNull();
    act(() => setSwitches(['android-tools']));
    expect(screen.getByTestId('android-badge').textContent).toBe('Debugging ON · Demo Phone 9');
    act(() => useApp.setState({ android: null }));
  });

  it('hidden with no phone; steady red with the model while one is there; opens the Phone window', async () => {
    useApp.setState({ android: { devices: [], at: 0 } });
    render(view());
    expect(screen.queryByTestId('android-badge')).toBeNull();
    act(() => useApp.setState({ android: { devices: [{ serial: '192.168.201.103:41000', state: 'device', model: 'Demo_Phone_9', wireless: true }], at: 1 } }));
    const b = screen.getByTestId('android-badge');
    expect(b.textContent).toBe('Debugging ON · Demo Phone 9');
    expect(b.style.background).toBe('rgb(220, 38, 38)');
    expect(b.className).not.toMatch(/flash/);
    fireEvent.click(b);
    expect(went).toEqual([{ page: 'sessions' }]);
    await waitFor(() => expect(ensured).toEqual(['phone']));
    act(() => useApp.setState({ android: null }));
    expect(screen.queryByTestId('android-badge')).toBeNull();
  });

  it('stays red after the phone left the list while its Wireless debugging could not be switched off', () => {
    useApp.setState({ android: { devices: [], at: 0 } });
    render(view());
    expect(screen.queryByTestId('android-badge')).toBeNull();
    act(() => useStillOn.setState({ still: { serial: '192.168.201.103:41000', name: 'Demo Phone 9', text: 'Could not switch it off.' } }));
    const b = screen.getByTestId('android-badge');
    expect(b.textContent).toBe('Debugging still ON · Demo Phone 9');
    expect(b.title).toContain('could not be switched off');
    // A phone listed again: the usual label, the stuck one still in the tooltip.
    act(() => useApp.setState({ android: { devices: [{ serial: '192.168.201.107:42000', state: 'device', model: 'Demo_Phone_8', wireless: true }], at: 1 } }));
    expect(screen.getByTestId('android-badge').textContent).toBe('Debugging ON · Demo Phone 8');
    expect(screen.getByTestId('android-badge').title).toContain('Demo Phone 9 (192.168.201.103:41000)');
    act(() => { useApp.setState({ android: { devices: [], at: 2 } }); useStillOn.setState({ still: null }); });
    expect(screen.queryByTestId('android-badge')).toBeNull();
  });

  it('the test phone never lights it; a daily phone connected at the same time still does', () => {
    const TEST = { serial: 'TEST12345', state: 'device', model: 'Demo_Phone_5', wireless: false, testPhone: true, phoneId: 'TEST12345' };
    useApp.setState({ android: { devices: [TEST], at: 0 } });
    render(view());
    expect(screen.queryByTestId('android-badge')).toBeNull();
    act(() => useApp.setState({ android: { devices: [TEST, { serial: '192.168.201.103:41000', state: 'device', model: 'Demo_Phone_9', wireless: true }], at: 1 } }));
    const b = screen.getByTestId('android-badge');
    expect(b.textContent).toBe('Debugging ON · Demo Phone 9');
    expect(b.title).toContain('Demo_Phone_5 (TEST12345, device, test phone)');
    act(() => useApp.setState({ android: { devices: [], at: 2 } }));
  });

  it('a click opens the Phone window on the phone it names, even after that worksheet had the test phone picked', async () => {
    const TEST = { serial: 'TEST12345', state: 'device', model: 'Demo_Phone_5', wireless: false, testPhone: true, phoneId: 'TEST12345' };
    const PIXEL = { serial: '192.168.201.103:41000', state: 'device', model: 'Demo_Phone_9', wireless: true };
    // adb's order (USB first); the active worksheet's Phone window shows the spare, another worksheet too.
    useApp.setState({ android: { devices: [TEST, PIXEL], at: 0 } });
    useWorkbook.setState({ active: 'S1' });
    useAndroidShared.setState({ serial: { S1: TEST.serial, S2: TEST.serial }, show: {} });
    render(view());
    fireEvent.click(screen.getByTestId('android-badge'));
    expect(useAndroidShared.getState().serial).toEqual({ S1: PIXEL.serial, S2: TEST.serial });
    // Counted too: the Phone window shows that phone even with its "Add a phone or emulator" open.
    expect(useAndroidShared.getState().show).toEqual({ S1: 1 });
    await waitFor(() => expect(ensured).toEqual(['phone']));
    // Only the "still ON" warning (no phone listed): nothing to pick, the window still opens.
    act(() => { useApp.setState({ android: { devices: [], at: 1 } }); useStillOn.setState({ still: { serial: PIXEL.serial, name: 'Demo Phone 9', text: '' } }); });
    fireEvent.click(screen.getByTestId('android-badge'));
    expect(useAndroidShared.getState().serial).toEqual({ S1: PIXEL.serial, S2: TEST.serial });
    expect(useAndroidShared.getState().show).toEqual({ S1: 2 });
    await waitFor(() => expect(ensured).toEqual(['phone', 'phone']));
    useWorkbook.setState({ active: null });
    useAndroidShared.setState({ serial: {}, show: {} });
  });

  it('the "still ON" warning survives a page reload until it is dismissed', async () => {
    useStillOn.getState().set({ serial: '192.168.201.103:41000', name: 'Demo Phone 9', text: 'Could not switch it off.' });
    expect(JSON.parse(localStorage.getItem('cw-android-still-on') ?? 'null')).toMatchObject({ serial: '192.168.201.103:41000', name: 'Demo Phone 9' });
    vi.resetModules();
    const again = await import('./AndroidBadge');
    expect(again.useStillOn.getState().still).toEqual({ serial: '192.168.201.103:41000', name: 'Demo Phone 9', text: 'Could not switch it off.' });
    useStillOn.getState().set(null);
    expect(localStorage.getItem('cw-android-still-on')).toBeNull();
    localStorage.setItem('cw-android-still-on', '{not json');
    vi.resetModules();
    expect((await import('./AndroidBadge')).useStillOn.getState().still).toBeNull();
    localStorage.removeItem('cw-android-still-on');
  });
});
