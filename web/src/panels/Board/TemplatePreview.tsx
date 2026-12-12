import { useEffect, useState } from 'react';

/** A small live picture of a template's scene (the real Excalidraw renderer, as SVG), cached per template. */
const cache = new Map<string, string>();

export default function TemplatePreview({ id, scene, dark }: { id: string; scene?: { elements?: unknown[]; files?: Record<string, unknown> }; dark: boolean }) {
  const key = `${id}:${dark ? 'd' : 'l'}`;
  const [svg, setSvg] = useState<string | null>(cache.get(key) ?? null);
  useEffect(() => {
    if (svg || !scene?.elements?.length) return;
    let live = true;
    void (async () => {
      try {
        const { exportToSvg, restoreElements } = await import('@excalidraw/excalidraw');
        const el = await exportToSvg({
          elements: restoreElements(scene.elements as never, null) as never,
          files: (scene.files ?? {}) as never,
          appState: { exportBackground: false, exportWithDarkMode: dark, exportPadding: 8 } as never,
        });
        el.setAttribute('width', '100%'); el.setAttribute('height', '100%');
        el.setAttribute('preserveAspectRatio', 'xMidYMid meet');
        const s = new XMLSerializer().serializeToString(el);
        cache.set(key, s);
        if (live) setSvg(s);
      } catch { /* preview is a nicety */ }
    })();
    return () => { live = false; };
  }, [key, scene, dark, svg]);
  if (!scene?.elements?.length) return <div className="tpl-preview tpl-empty">Empty canvas</div>;
  // As an <img>: an SVG loaded as an image can never run script.
  return svg ? <img className="tpl-preview" alt="" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} /> : <div className="tpl-preview tpl-empty">…</div>;
}
