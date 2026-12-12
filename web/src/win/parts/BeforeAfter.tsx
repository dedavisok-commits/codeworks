import { useEffect, useState } from 'react';
import { changedAreas, clock, imageUrl, loadPixels, notYetMessage, type Area, type CompareSummary, type Pixels, type Snap } from './beforeAfter';

/**
 * The Before / after view (web/src/win/parts/beforeAfter.ts), over the page of a Browser or Preview window: the picture
 * from before the change and the one from after it, side by side or one over the other with a slider, the parts that
 * changed outlined. 'Looks right' ends the comparison; 'Not yet' puts the owner's note and both pictures in the message box.
 * Plain elements and the app's CSS variables, so it looks the same in both windows.
 */

/** The outline colour of a changed part: a pink that stands out on most pages and differs from Pick's orange. */
export const CHANGED_COLOR = '#ec4899';

type Done = { areas: Area[]; more: number; width: number; height: number };

interface Props {
  sessionId: string;
  win: string;
  compare: CompareSummary & { after: Snap };
  /** Taking the after picture again is running (the window says what it is doing). */
  busy?: boolean;
  onLooksRight(): void;
  /** Put this message in the message box. Resolves when it is there; a rejection's message is shown in the view. */
  onNotYet(text: string): Promise<void>;
  onRetake(): void;
  onClose(): void;
  /** How a picture's pixels are read (tests replace it). */
  load?: (url: string) => Promise<Pixels>;
}

/** The outlines of the changed parts over one picture, placed in percent of its size (they follow any zoom). */
function Outlines({ areas, w, h, testid }: { areas: Area[]; w: number; h: number; testid: string }) {
  return (
    <>
      {areas.map((a, i) => (
        <div key={i} data-testid={testid} style={{
          position: 'absolute', left: `${(a.x / w) * 100}%`, top: `${(a.y / h) * 100}%`, width: `${(a.w / w) * 100}%`, height: `${(a.h / h) * 100}%`,
          outline: `2px solid ${CHANGED_COLOR}`, background: 'rgba(236,72,153,.12)', boxSizing: 'border-box', pointerEvents: 'none',
        }} />
      ))}
    </>
  );
}

export default function BeforeAfter({ sessionId, win, compare, busy, onLooksRight, onNotYet, onRetake, onClose, load = loadPixels }: Props) {
  const [mode, setMode] = useState<'side' | 'slider'>('side');
  const [outline, setOutline] = useState(true);
  const [split, setSplit] = useState(50);
  const [diff, setDiff] = useState<Done | null>(null);
  const [err, setErr] = useState('');
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const [placing, setPlacing] = useState(false);
  const [placeErr, setPlaceErr] = useState('');
  const { before, after } = compare;
  const beforeUrl = imageUrl(sessionId, win, 'before', before.at);
  const afterUrl = imageUrl(sessionId, win, 'after', after.at);

  // Compare the two pictures here: read both, then outline where they differ.
  useEffect(() => {
    let live = true;
    setDiff(null); setErr('');
    void Promise.all([load(beforeUrl), load(afterUrl)])
      .then(([a, b]) => { if (live) setDiff(changedAreas(a, b)); })
      .catch((e) => { if (live) setErr((e as Error).message || "The pictures couldn't be compared."); });
    return () => { live = false; };
  }, [beforeUrl, afterUrl]);

  const count = diff ? diff.areas.length + diff.more : 0;
  const status = err ? err
    : !diff ? 'Comparing the two pictures…'
      : count === 0 ? 'No differences found: the two pictures are the same.'
        : `${count} changed ${count === 1 ? 'part' : 'parts'}${diff.more ? ` (the ${diff.areas.length} biggest are outlined)` : ''}`;
  const sameSize = before.width === after.width && before.height === after.height;
  const shown = outline && diff ? diff.areas : [];

  const notYet = async () => {
    setPlacing(true); setPlaceErr('');
    // CSS pixels per picture pixel: the outlines are measured on the after picture.
    const scale = diff && diff.width ? after.width / diff.width : 1;
    try { await onNotYet(notYetMessage({ before, after }, note, diff?.areas ?? [], scale, diff?.more ?? 0)); setAsking(false); setNote(''); }
    catch (e) { setPlaceErr((e as Error).message); }
    finally { setPlacing(false); }
  };

  const label = (t: string) => <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--fg-2)', marginBottom: 4 }}>{t}</div>;
  const picture = (url: string, alt: string, testid: string, overlay?: React.ReactNode, style?: React.CSSProperties) => (
    <div style={{ position: 'relative', lineHeight: 0, border: '1px solid var(--border)', ...style }}>
      <img src={url} alt={alt} data-testid={testid} draggable={false} style={{ width: '100%', height: 'auto', display: 'block' }} />
      {overlay}
    </div>
  );
  const areasOn = (w: number, h: number, testid: string) => diff && <Outlines areas={shown} w={diff.width || w} h={diff.height || h} testid={testid} />;

  return (
    <div data-testid="before-after" role="dialog" aria-label="Before and after" data-cw-nonblocking=""
      style={{ position: 'absolute', inset: 0, zIndex: 20, display: 'grid', gridTemplateRows: 'auto auto minmax(0, 1fr)', background: 'var(--bg)', color: 'var(--fg)' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', padding: '6px 8px', borderBottom: '1px solid var(--border)', background: 'var(--bg-2)' }}>
        <b style={{ marginRight: 6 }}>Before / after</b>
        <button className={`btn sm${mode === 'side' ? ' primary' : ''}`} aria-pressed={mode === 'side'} onClick={() => setMode('side')} data-testid="ba-side">Side by side</button>
        <button className={`btn sm${mode === 'slider' ? ' primary' : ''}`} aria-pressed={mode === 'slider'} onClick={() => setMode('slider')} data-testid="ba-slider">Slider</button>
        <label style={{ display: 'inline-flex', gap: 4, alignItems: 'center', fontSize: 12, marginLeft: 4 }}>
          <input type="checkbox" checked={outline} onChange={(e) => setOutline(e.target.checked)} data-testid="ba-outline" /> Outline the changes
        </label>
        <span data-testid="ba-status" role="status" style={{ fontSize: 12, color: err ? 'var(--error)' : count ? CHANGED_COLOR : 'var(--fg-2)', fontWeight: count ? 600 : 400, marginLeft: 6 }}>{status}</span>
        <span style={{ flex: 1 }} />
        <button className="btn sm" disabled={busy} onClick={onRetake} title="Load the page again and take a fresh after picture (for a page that was still changing)" data-testid="ba-retake">{busy ? 'Taking it…' : 'Take the after picture again'}</button>
        <button className="btn sm" onClick={() => { setAsking((v) => !v); setPlaceErr(''); }} data-testid="ba-notyet">Not yet</button>
        <button className="btn sm primary" onClick={onLooksRight} data-testid="ba-ok">Looks right</button>
        <button className="btn sm ghost" onClick={onClose} title="Close this view; the comparison stays (Show brings it back)" aria-label="Close the Before / after view" data-testid="ba-close">✕</button>
      </div>
      <div>
        {asking && (
          <div data-testid="ba-notyet-box" style={{ display: 'grid', gap: 6, padding: '6px 8px', borderBottom: '1px solid var(--border)', background: 'var(--needs-bg)' }}>
            <textarea rows={2} autoFocus aria-label="What still isn't right?" placeholder="What still isn't right? e.g. the gap under the heading is still too big"
              value={note} onChange={(e) => setNote(e.target.value)} data-testid="ba-note" />
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: 'var(--fg-2)', flex: 1, minWidth: 200 }}>Your note and both pictures go in the message box, not sent: read it and press Send there.</span>
              <button className="btn sm primary" disabled={placing} onClick={() => void notYet()} data-testid="ba-notyet-send">{placing ? 'Putting it there…' : 'Put it in the message box'}</button>
              <button className="btn sm" onClick={() => setAsking(false)}>Cancel</button>
            </div>
            {placeErr && <span role="alert" style={{ color: 'var(--error)', fontSize: 12 }}>It couldn't go in the message box: {placeErr}</span>}
          </div>
        )}
        {!sameSize && (
          <div style={{ fontSize: 12, padding: '4px 8px', color: 'var(--fg-2)', borderBottom: '1px solid var(--border)' }} data-testid="ba-sizes">
            The window was a different size for the two pictures ({before.width}×{before.height} before, {after.width}×{after.height} after), so the parts only one picture has count as changed.
          </div>
        )}
        {after.url !== before.url && (
          <div style={{ fontSize: 12, padding: '4px 8px', color: 'var(--fg-2)', borderBottom: '1px solid var(--border)' }}>The page went on to another address after loading: {after.url}</div>
        )}
      </div>
      <div style={{ overflow: 'auto', padding: 8, minHeight: 0 }}>
        {mode === 'side' ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 10, alignItems: 'start' }}>
            <div>{label(`Before · ${clock(before.at)}`)}{picture(beforeUrl, 'Before the change', 'ba-before', areasOn(before.width, before.height, 'ba-area-before'))}</div>
            <div>{label(`After · ${clock(after.at)}`)}{picture(afterUrl, 'After the change', 'ba-after', areasOn(after.width, after.height, 'ba-area'))}</div>
          </div>
        ) : (
          <div style={{ maxWidth: 1600, margin: '0 auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>{label(`Before · ${clock(before.at)}`)}{label(`After · ${clock(after.at)}`)}</div>
            <div style={{ position: 'relative' }}>
              {picture(beforeUrl, 'Before the change', 'ba-before')}
              {/* The after picture over it, shown right of the slider's line. */}
              <div style={{ position: 'absolute', inset: 0, clipPath: `inset(0 0 0 ${split}%)` }} data-testid="ba-after-clip">
                {picture(afterUrl, 'After the change', 'ba-after', areasOn(after.width, after.height, 'ba-area'), { height: '100%' })}
              </div>
              <div style={{ position: 'absolute', top: 0, bottom: 0, left: `${split}%`, width: 2, marginLeft: -1, background: CHANGED_COLOR, pointerEvents: 'none' }} />
            </div>
            <input type="range" min={0} max={100} value={split} onChange={(e) => setSplit(Number(e.target.value))} aria-label="Slide between before and after" data-testid="ba-range" style={{ width: '100%', marginTop: 6 }} />
          </div>
        )}
      </div>
    </div>
  );
}
