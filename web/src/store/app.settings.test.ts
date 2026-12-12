import { describe, expect, it, vi } from 'vitest';
import { useApp } from './app';

describe('a settings save announced by the server', () => {
  it('makes this window load its settings again (a save on another device reaches the Settings page)', () => {
    const loadSettings = vi.fn(async () => undefined);
    useApp.setState({ loadSettings });
    useApp.getState().onMessage({ t: 'settings' });
    expect(loadSettings).toHaveBeenCalledTimes(1);
  });
});
