// The page script for e2e/flowchart-render.spec.ts: the Flowchart window's real Picture (MermaidPicture.tsx), bundled by the
// spec with esbuild, and nothing else.
//   window.renderPicture(text, theme?, fresh?)  mounts the Picture (fresh = a new component, the default; false = the same
//                                               one gets the new text, as typing does). The last onError is in window.__error.
import { createRoot } from 'react-dom/client';
import MermaidPicture, { type PictureError, type PictureTheme } from '../web/src/win/parts/flowchart/MermaidPicture';

type W = Window & {
  __error: PictureError | null;
  __drawn?: number;
  __pwned?: unknown;
  renderPicture: (text: string, theme?: PictureTheme, fresh?: boolean) => void;
};
const w = window as unknown as W;
const root = createRoot(document.getElementById('root') as HTMLElement);
let n = 0;
w.__error = null;
w.renderPicture = (text, theme = 'dark', fresh = true) => {
  if (fresh) n += 1;
  w.__error = null;
  root.render(<div style={{ width: 800, height: 600 }}><MermaidPicture key={n} text={text} theme={theme} onError={(e) => { w.__error = e; if (e === null) w.__drawn = (w.__drawn ?? 0) + 1; }} /></div>);
};
