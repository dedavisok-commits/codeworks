// The page script for e2e/flowchart-canvas.spec.ts: the Flowchart window's real canvas (Canvas.tsx) with the real Mermaid
// model behind it (model/applyEdit), bundled by the spec with esbuild. It stands in for useDiagramDoc: the text and layout
// live here, and window.__state shows them to the spec. window.showDiagram(text, layout?) mounts a diagram.
import { useCallback, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import Canvas from '../web/src/win/parts/flowchart/Canvas';
import { applyEdit, parseDiagram } from '../web/src/win/parts/flowchart/model';
import type { EditOp, Highlights, Layout } from '../web/src/win/parts/flowchart/model/types';

interface State { text: string; layout: Layout; moves: Array<{ positions: Record<string, { x: number; y: number }>; final: boolean }>; errors: string[] }
type W = Window & { __state: State; outsideChange: (text: string, marks: Highlights) => void; showDiagram: (text: string, layout?: Layout, scale?: number) => void };
const w = window as unknown as W;

function Harness({ text0, layout0, scale }: { text0: string; layout0: Layout; scale: number }) {
  const [text, setText] = useState(text0);
  const [layout, setLayout] = useState(layout0);
  const [highlights, setHighlights] = useState<Highlights | null>(null);
  w.outsideChange = (next: string, marks: Highlights) => { live.current.text = next; w.__state.text = next; setText(next); setHighlights(marks); };
  const live = useRef({ text: text0, layout: layout0 });
  const diagram = useMemo(() => parseDiagram(text), [text]);
  const onEdit = useCallback((op: EditOp) => {
    try {
      const r = applyEdit(live.current.text, op);
      live.current.text = r.text;
      w.__state.text = r.text;
      setText(r.text);
      return r;
    } catch (e) { w.__state.errors.push((e as Error).message); return undefined; }
  }, []);
  const onMove = useCallback((positions: Record<string, { x: number; y: number }>, final: boolean) => {
    w.__state.moves.push({ positions, final });
    const next: Layout = { version: 1, nodes: { ...live.current.layout.nodes, ...positions } };
    live.current.layout = next;
    w.__state.layout = next;
    setLayout(next);
  }, []);
  return <div id="stage" style={{ width: 1100 / scale, height: 700 / scale, zoom: scale }}><Canvas diagram={diagram} layout={layout} highlights={highlights} onEdit={onEdit} onMove={onMove} scale={scale} /></div>;
}

const root = createRoot(document.getElementById('root') as HTMLElement);
let n = 0;
w.showDiagram = (text, layout = { version: 1, nodes: {} }, scale = 1) => {
  n += 1;
  w.__state = { text, layout, moves: [], errors: [] };
  root.render(<FluentProvider theme={webLightTheme}><Harness key={n} text0={text} layout0={layout} scale={scale} /></FluentProvider>);
};
