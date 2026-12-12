import { useEffect, useState } from 'react';
import { FluentProvider, Card, Field, Input, Button, Text, Title2, MessageBar, MessageBarBody, Dialog, DialogSurface } from '@fluentui/react-components';
import { api, ApiError, signedIn } from '../lib/api';
import { darkTheme, lightTheme, autoScale } from '../win/theme';
import { IS_CLEAN, PROFILE } from '../profile';

/** Shown when CodeWorks can't be reached at all (offline, or the service restarting). public/phone.html says the same. */
export const UNREACHABLE = "Can't reach CodeWorks. Check the connection and try again.";

/** Above everything the app draws, the board's full-screen presenter (z-index 2147483000) included. */
const TOP = 2147483600;

/**
 * The sign-in's surface carries the attribute data-cw-signin. Whatever takes the keys of the whole window (the board's
 * presenter listens at the window, before anything else) leaves alone the keys and pastes aimed in here: the password,
 * Enter, Backspace…
 */
export const inSignIn = (target: EventTarget | null): boolean => target instanceof Element && target.closest('[data-cw-signin]') !== null;

/**
 * Windows 11-style sign-in, scaled for big monitors like the rest of the app: just the password,
 * asked only after a day away. The server decides which devices may sign in at all (at home; a clean server lets in
 * whoever carries its Cloudflare Access pass, and has no device wording).
 * `lapsed`: the login ran out while the app was open. The sign-in then covers the app as an alert dialog (no Esc, no
 * click-away; the app's keys and focus are held off), and the app underneath carries on as it was after the password.
 */
export default function Login({ onDone, lapsed = false }: { onDone: () => void; lapsed?: boolean }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dark = lapsed ? document.documentElement.dataset.theme !== 'light' : !window.matchMedia('(prefers-color-scheme: light)').matches;
  useEffect(() => {
    // On its own, the page sets the text size; over the app, the app's own size (Settings › UI scale) stays.
    if (!lapsed) { document.documentElement.style.setProperty('zoom', String(autoScale())); return; }
    // Something shown full screen on its own (the board's presenter) would hide the sign-in: leave full screen.
    const full = document.fullscreenElement;
    if (full && full !== document.documentElement) void document.exitFullscreen?.().catch(() => undefined);
  }, [lapsed]);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const r = await api<{ csrf: string }>('/api/login', { body: { password } });
      signedIn(r.csrf);
      onDone();
    } catch (err) {
      // The server's own words: "This device can't sign in to CodeWorks." (403), "Wrong password" (401), or the
      // lockout after too many wrong tries (429).
      // A clean server has no device stamp; one whose setup was started again answers "Setup not finished": the page
      // reloads into the Welcome page.
      if (IS_CLEAN && err instanceof ApiError && err.message === 'Setup not finished') { location.reload(); return; }
      setError(err instanceof ApiError ? err.message : UNREACHABLE);
    } finally { setBusy(false); }
  };
  const fields = (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <img src="/icon.svg" width={48} height={48} alt="" />
        <div><Title2>CodeWorks</Title2><Text block size={300} style={{ opacity: .7 }}>Claude Code command center</Text></div>
      </div>
      {lapsed && <Text block>You were signed out. Sign in to carry on where you left off.</Text>}
      <input value={PROFILE.loginUser} readOnly autoComplete="username" style={{ display: 'none' }} />
      <Field label="Password" size="large">
        <Input type="password" size="large" value={password} onChange={(_, d) => setPassword(d.value)} autoFocus autoComplete="current-password" />
      </Field>
      {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
      <Button appearance="primary" size="large" type="submit" disabled={!password || busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
    </>
  );
  if (lapsed) {
    return (
      <FluentProvider theme={dark ? darkTheme : lightTheme} style={{ display: 'contents' }}>
        <Dialog open modalType="alert">
          <DialogSurface aria-label="Sign in to CodeWorks" data-testid="login-lapsed" data-cw-signin=""
            backdrop={{ style: { background: dark ? '#202020' : '#f3f3f3', zIndex: TOP } }}
            style={{ width: 'min(440px, calc(92vw / var(--cw-scale, 1)))', padding: 32, zIndex: TOP }}>
            <form onSubmit={submit} style={{ display: 'grid', gap: 18 }}>{fields}</form>
          </DialogSurface>
        </Dialog>
      </FluentProvider>
    );
  }
  return (
    <FluentProvider theme={dark ? darkTheme : lightTheme} style={{ minHeight: `calc(100dvh / ${autoScale()})`, display: 'grid', placeItems: 'center', padding: 16, background: dark ? '#202020' : '#f3f3f3' }}>
      <form onSubmit={submit} data-cw-signin="">
        <Card style={{ width: `min(440px, calc(92vw / ${autoScale()}))`, padding: 32, gap: 18 }}>{fields}</Card>
      </form>
    </FluentProvider>
  );
}
