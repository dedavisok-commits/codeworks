/**
 * The Flowchart window's Picture: draws a Mermaid text with the real mermaid.
 * Mermaid runs inside a sealed frame (pictureFrame.ts), so nothing a diagram file holds reaches CodeWorks' page or the
 * network. Drawn 300 ms after the last change, the newest result winning. A text mermaid can't draw shows the reason in plain
 * words (and the line) over the last good picture, faded.
 */
import { useEffect, useRef, useState, type CSSProperties, type SyntheticEvent } from 'react';
import { PICTURE_ALLOW, PICTURE_SANDBOX, pictureFrame, readFrameMessage, type PictureFrame } from './pictureFrame';

export type PictureTheme = 'dark' | 'light';
export type PictureError = { message: string; line?: number };

/** Mermaid's error in plain words: its text, and the line it names (if it names one). */
export function explainError(e: unknown): PictureError {
  const raw = e instanceof Error ? e.message : typeof e === 'string' ? e : (e as { str?: string } | null)?.str ?? 'unknown problem';
  const message = String(raw).replace(/\s+$/, '');
  const m = /\bline\s+(\d+)/i.exec(message);
  return m ? { message, line: Number(m[1]) } : { message };
}

function docTheme(): PictureTheme {
  try { return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
}

/** CodeWorks' own theme (App.tsx sets <html data-theme>), followed live. */
function useDocTheme(): PictureTheme {
  const [t, setT] = useState<PictureTheme>(docTheme);
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return;
    const mo = new MutationObserver(() => setT(docTheme()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, []);
  return t;
}

const DEBOUNCE_MS = 300;
/** A second load of the frame means something in it navigated: the frame goes. */
const LEFT_FRAME = "This diagram tried to take the picture to another page, so the picture was stopped. The file wasn't changed.";

export default function MermaidPicture({ text, theme, className, onError }: {
  text: string; theme?: PictureTheme; className?: string; onError?: (e: PictureError | null) => void;
}) {
  const docT = useDocTheme();
  const th = theme ?? docT;
  const [frame, setFrame] = useState<PictureFrame | null>(null);
  const [ready, setReady] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const [error, setError] = useState<PictureError | null>(null);
  const [fit, setFit] = useState(true);
  /** A new number is a new frame: after one was stopped, the next change of text starts clean. */
  const [generation, setGeneration] = useState(0);
  const [stopped, setStopped] = useState(false);
  const iframe = useRef<HTMLIFrameElement>(null);
  const seq = useRef(0);
  const loads = useRef(0);
  const stoppedOn = useRef<string | null>(null);
  const onErr = useRef(onError);
  onErr.current = onError;
  const fail = (e: PictureError) => { setError(e); onErr.current?.(e); };

  useEffect(() => {
    let live = true;
    pictureFrame().then((f) => { if (live) setFrame(f); }, (e: Error) => { if (live) fail({ message: e.message }); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!iframe.current || e.source !== iframe.current.contentWindow) return; // only this frame, and only its known shapes
      const m = readFrameMessage(e.data);
      if (!m) return;
      if (m.type === 'ready') { setReady(true); return; }
      if (m.id !== seq.current) return; // a newer text is on its way
      if (m.type === 'drawn') { setDrawn(true); setError(null); onErr.current?.(null); } else fail(explainError(m.message));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    const id = ++seq.current;
    const post = (m: unknown) => iframe.current?.contentWindow?.postMessage(m, '*');
    if (!text.trim()) { post({ type: 'clear' }); setDrawn(false); setError(null); onErr.current?.(null); return; }
    if (!ready) return;
    const timer = setTimeout(() => post({ type: 'draw', id, text, theme: th }), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text, th, ready]);

  // Only a new text starts a stopped frame again, with a clean count of its loads.
  useEffect(() => {
    if (!stopped || text === stoppedOn.current) return;
    loads.current = 0;
    setStopped(false); setReady(false); setDrawn(false); setError(null); setGeneration((g) => g + 1);
  }, [text, stopped]);
  useEffect(() => () => { seq.current += 1; }, []);

  // A click in the frame takes the keyboard into it, where Ctrl+Z can't reach the window: it goes back at once.
  useEffect(() => {
    const onBlur = () => setTimeout(() => {
      const f = iframe.current;
      if (f && document.activeElement === f) (f.closest('[tabindex]') as HTMLElement | null)?.focus({ preventScroll: true });
    }, 0);
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, []);

  // Fit: the picture scales to the pane's width. 100%: its own size, with scrolling.
  useEffect(() => { iframe.current?.contentWindow?.postMessage({ type: 'fit', fit }, '*'); }, [fit, drawn]);

  const onLoad = (_e: SyntheticEvent<HTMLIFrameElement>) => {
    loads.current += 1;
    if (loads.current > 1) { stoppedOn.current = text; setStopped(true); setReady(false); fail({ message: LEFT_FRAME }); }
  };

  const lines = error ? error.message.split('\n') : [];
  const btn = (on: boolean): CSSProperties => ({
    font: 'inherit', fontSize: 12, padding: '2px 8px', cursor: 'pointer', color: on ? 'var(--accent-fg, #000)' : 'var(--fg-2, #ccc)',
    background: on ? 'var(--accent, #4cc2ff)' : 'var(--bg-3, #2d2d2d)', border: '1px solid var(--border, #3a3a3a)',
  });
  // Chrome's `csp` attribute (CSP Embedded Enforcement) is not in React's types, so it goes as a plain attribute.
  const sealed = frame ? ({ csp: frame.csp } as Record<string, string>) : {};
  return (
    <div className={className} data-testid="mermaid-picture" style={{ position: 'relative', display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' }}>
      <div style={{ display: 'flex', gap: 0, padding: '4px 6px', flex: '0 0 auto' }}>
        <button type="button" data-testid="picture-fit" aria-pressed={fit} style={{ ...btn(fit), borderRadius: '4px 0 0 4px' }} onClick={() => setFit(true)}>Fit</button>
        <button type="button" data-testid="picture-100" aria-pressed={!fit} style={{ ...btn(!fit), borderRadius: '0 4px 4px 0', borderLeft: 0 }} onClick={() => setFit(false)}>100%</button>
      </div>
      <div style={{ position: 'relative', flex: '1 1 auto', minHeight: 0, overflow: 'hidden' }}>
        {frame && !stopped && (
          <iframe key={generation} ref={iframe} {...sealed} data-testid="picture-frame" title="Picture of the diagram" srcDoc={frame.srcDoc} sandbox={PICTURE_SANDBOX} allow={PICTURE_ALLOW}
            referrerPolicy="no-referrer" tabIndex={-1} onLoad={onLoad} style={{ width: '100%', height: '100%', border: 0, display: 'block', background: 'transparent', opacity: error ? 0.3 : 1, transition: 'opacity .15s' }} />
        )}
        {!drawn && !error && <div style={{ position: 'absolute', top: 0, left: 0, padding: 12, color: 'var(--fg-3, #9d9d9d)', fontSize: 13, pointerEvents: 'none' }}>{text.trim() ? 'Drawing…' : 'Nothing to draw yet. Add a box in the canvas or type in Text.'}</div>}
        {error && (
          <div role="alert" data-testid="picture-error" style={{ position: 'absolute', top: 8, left: 8, right: 8, padding: '8px 10px', borderRadius: 6, background: 'var(--bg-2, #272727)', color: 'var(--fg, #fff)', border: '1px solid #e5484d', fontSize: 13 }}>
            <div style={{ fontWeight: 600 }}>The picture can't be drawn: {lines[0]}</div>
            {error.line !== undefined && <div style={{ marginTop: 2 }}>Line {error.line}</div>}
            {lines.length > 1 && <pre style={{ margin: '6px 0 0', fontSize: 11, whiteSpace: 'pre-wrap', fontFamily: 'var(--mono, monospace)', color: 'var(--fg-2, #d0d0d0)' }}>{lines.slice(1).join('\n')}</pre>}
          </div>
        )}
      </div>
    </div>
  );
}
