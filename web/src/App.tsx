import { Suspense, useEffect, useState } from 'react';
import { api, setCsrf } from './lib/api';
import { connectHub } from './lib/ws';
import { keepLoginFresh, resumeLogin } from './lib/keepAlive';
import { useApp } from './store/app';
import { subscribe, tellOthers } from './lib/channel';
import { lazyPage } from './lib/lazyPage';
import Login from './shell/Login';
import Welcome from './shell/Welcome';
import { IS_CLEAN } from './profile';
import { applyEditionInfo, type EditionInfo } from './lib/edition';
import WinShell from './win/Shell';
import MobileShell from './shell/MobileShell';
import Overlays from './shell/Overlays';
import Announcer from './components/Announcer';
import Shortcuts from './shell/Shortcuts';
import { SCREEN } from './win/screens/protocol';
import Tour from './win/parts/Tour';
import { usePresenting } from './features/projector/store';

/** An extra screen's page (`/?screen=2` or `3`): more of the session's windows, no tabs or ribbon. */
const ScreenShell = lazyPage(() => import('./win/screens/ScreenShell'));

function useIsMobile() {
  const q = '(max-width: 599px)'; // phones; tablets and up get the Windows 11 shell
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const h = () => setM(mq.matches);
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, []);
  return m;
}

/**
 * 'checking': the first /api/me is on its way. 'out': this page opened without a login, so the sign-in page is all
 * there is. 'in': signed in. 'lapsed': the login ran out while the app was open (a day away, a computer that slept
 * through it); the sign-in goes over the app, which stays mounted underneath, so its worksheets, windows and typed
 * drafts are all still there after the password.
 */
type Auth = 'checking' | 'out' | 'in' | 'lapsed';

export default function App() {
  const [auth, setAuth] = useState<Auth>('checking');
  const presenting = usePresenting();
  // A clean server: GET /api/edition first (the owner's name, the preview door's address, and whether setup is still
  // under way, in which case the Welcome page shows instead of the sign-in). Never asked at home.
  const [setup, setSetup] = useState<EditionInfo['setup'] | undefined>(IS_CLEAN ? undefined : null);
  useEffect(() => {
    if (!IS_CLEAN) return;
    api<EditionInfo>('/api/edition').then((i) => { applyEditionInfo(i); setSetup(i.setup); }).catch(() => setSetup(null));
  }, []);
  const theme = useApp((s) => s.settings?.theme ?? 'dark');
  const mobile = useIsMobile();

  useEffect(() => {
    api<{ csrf: string }>('/api/me').then((r) => { setCsrf(r.csrf); setAuth('in'); }).catch(() => setAuth((a) => (a === 'checking' ? 'out' : a)));
    const out = () => setAuth((a) => (a === 'in' ? 'lapsed' : a === 'checking' ? 'out' : a));
    window.addEventListener('cw-logged-out', out);
    return () => window.removeEventListener('cw-logged-out', out);
  }, []);

  // Signed in: live events, settings and the keep-alive. Signed out, all of it stops until the password is back.
  useEffect(() => {
    if (auth !== 'in' || setup !== null) return;
    void useApp.getState().loadSettings();
    void useApp.getState().loadProjects();
    const stop = connectHub();
    const unsub = subscribe((m) => { if (m.t === 'settings' || m.t === 'theme') void useApp.getState().loadSettings(); });
    const stopKeepAlive = keepLoginFresh();
    return () => { stop(); unsub(); stopKeepAlive(); };
  }, [auth, setup]);

  // Signed out: when another window of this browser signs in, or this one comes back into view after that, it uses
  // the same login instead of asking for the password a second time.
  const waiting = auth === 'out' || auth === 'lapsed';
  useEffect(() => {
    if (!waiting) return;
    let live = true;
    const retry = () => { void resumeLogin().then((ok) => { if (ok && live) setAuth('in'); }); };
    const onShow = () => { if (document.visibilityState === 'visible') retry(); };
    const unsub = subscribe((m) => { if (m.t === 'signed-in') retry(); });
    document.addEventListener('visibilitychange', onShow);
    return () => { live = false; unsub(); document.removeEventListener('visibilitychange', onShow); };
  }, [waiting]);

  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);

  const signedIn = () => { setAuth('in'); tellOthers({ t: 'signed-in' }); };

  if (setup === undefined) return null;
  if (setup) return <Welcome setup={setup} onDone={() => { setSetup(null); signedIn(); }} />;
  if (auth === 'checking') return null;
  if (auth === 'out') return <Login onDone={signedIn} />;
  // An extra screen, however narrow (never the phone layout). Main's notifications, page title and keyboard shortcuts
  // stay with main, so no Overlays or Shortcuts here.
  if (SCREEN > 1) {
    return (
      <>
        <Suspense fallback={null}><ScreenShell /></Suspense>
        {auth === 'lapsed' && <Login lapsed onDone={signedIn} />}
      </>
    );
  }
  return (
    <>
      {mobile && !presenting ? <MobileShell /> : <WinShell />}
      {/* Projector layout: no notifications, banner, shortcuts or tour while presenting. */}
      <Announcer />
      {!presenting && <Overlays />}
      {auth === 'in' && !presenting && <Shortcuts />}
      {auth === 'in' && !mobile && !presenting && <Tour />}
      {auth === 'lapsed' && <Login lapsed onDone={signedIn} />}
    </>
  );
}
