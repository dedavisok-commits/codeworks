import { createRoot } from 'react-dom/client';
import { FluentProvider } from '@fluentui/react-components';
import '../src/theme/theme.css';
import '../src/win/win.css';
import { lightTheme } from '../src/win/theme';
import MarkupEditor from '../src/win/parts/markup/MarkupEditor';
import PageMarkup from '../src/win/parts/markup/PageMarkup';
import Composer from '../src/win/parts/Composer';
import type { SessionView } from '../src/lib/types';

/**
 * The fit check's page (e2e/fit/markup-fit.spec.ts): one of the Mark up editors on its own, under the text size's page
 * zoom set exactly as the shell sets it (Shell.tsx useWinChrome). ?show=editor (the picture editor, a dialog) or ?show=page
 *
 * (Mark up a page, inside a window-sized box as the Browser window holds it; &win=<w>x<h> its size on screen).
 * ?show=composer: the Conversation window's message box for a pretend session of the test project (e2e/fit/rewrite.spec.ts,
 * Rewrite and Revert); &short=1 folds it as a short window does.
 */
const q = new URLSearchParams(location.search);
const scale = Number(q.get('scale') ?? 1);
document.documentElement.style.setProperty('zoom', String(scale));
document.documentElement.style.setProperty('--cw-scale', String(scale));
document.body.classList.add('win');
document.body.style.margin = '0';

const [ww, wh] = (q.get('win') ?? '900x600').split('x').map(Number);
// A pretend session of the test project: nothing here is a real session, and the spec answers every /api request.
const testSession = { id: 'fit-session', tmux: 'cw-fit', project: 'test', cwd: '/projects/test', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const body = q.get('show') === 'composer'
  ? (
    <div data-testid="fit-window" style={{ position: 'absolute', left: 10, top: 10, width: ww, boxSizing: 'border-box', border: '1px solid #888', background: '#fff' }}>
      <Composer session={testSession} short={q.get('short') === '1'} />
    </div>
  )
  : q.get('show') === 'page'
  ? (
    <div data-testid="fit-window" style={{ position: 'absolute', left: 10 / scale, top: 10 / scale, width: ww / scale, height: wh / scale, boxSizing: 'border-box', overflow: 'hidden', border: '1px solid #888' }}>
      <div style={{ position: 'relative', width: '100%', height: '100%' }}>
        <PageMarkup sessionId="fit" winId="w1" toMessageBox={async () => undefined} onClose={() => undefined} />
      </div>
    </div>
  )
  : <MarkupEditor sessionId="fit" file=".codeworks/uploads/fit.png" onClose={() => undefined} onSaved={() => undefined} />;

createRoot(document.getElementById('root')!).render(
  <FluentProvider theme={lightTheme} style={{ height: `calc(100dvh / ${scale})` }}>{body}</FluentProvider>,
);
