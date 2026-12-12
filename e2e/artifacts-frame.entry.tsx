// The parent page's script for e2e/artifacts-frame.spec.ts: the real SealedFrame, bundled by the spec with esbuild, and
// nothing else (bundled twice: production, and development for ?strict). window.showSealed(html, kind, n) shows a page; n is the key (a new n is a new frame); onBlocked counts, and keeps the reasons.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import SealedFrame from '../web/src/win/parts/SealedFrame';

type W = Window & { __blocked: number; __reasons: string[]; showSealed: (html: string, kind: 'html' | 'md', n: number) => void };
const w = window as unknown as W;
const root = createRoot(document.getElementById('root') as HTMLElement);
w.__blocked = 0;
w.__reasons = [];
w.showSealed = (html, kind, n) => {
  const el = <SealedFrame key={n} html={html} kind={kind} title="Artifact" onBlocked={(why) => { w.__blocked += 1; w.__reasons.push(why); }} style={{ height: 400 }} />;
  // ?strict: React's development build in StrictMode, as CodeWorks runs under its dev server (effects run twice).
  root.render(location.search.includes('strict') ? <StrictMode>{el}</StrictMode> : el);
};
