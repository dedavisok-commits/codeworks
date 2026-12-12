import { useEffect, useRef } from 'react';

export type MenuItem = { label: string; kbd?: string; run: () => void; disabled?: boolean } | 'sep';

export default function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('mousedown', down); window.removeEventListener('keydown', key); };
  }, [onClose]);
  const left = Math.min(x, window.innerWidth - 220);
  const top = Math.min(y, window.innerHeight - items.length * 34 - 10);
  return (
    <div ref={ref} className="ctx-menu" style={{ left, top }} role="menu">
      {items.map((it, i) => it === 'sep' ? <hr key={i} /> : (
        <button key={it.label} role="menuitem" disabled={it.disabled} style={it.disabled ? { opacity: .4 } : undefined} onClick={() => { it.run(); onClose(); }}>
          <span>{it.label}</span>{it.kbd && <kbd>{it.kbd}</kbd>}
        </button>
      ))}
    </div>
  );
}
