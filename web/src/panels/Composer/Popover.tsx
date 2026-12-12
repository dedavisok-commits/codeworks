import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/** Floating menu anchored to an element. Fixed positioning so the panel's overflow:hidden never clips it. */
export default function Popover({ anchor, onClose, children, label }: { anchor: HTMLElement | null; onClose: () => void; children: ReactNode; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<React.CSSProperties>({ visibility: 'hidden' });
  useLayoutEffect(() => {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const spaceAbove = r.top - 8;
    const spaceBelow = window.innerHeight - r.bottom - 8;
    const up = spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(340, up ? spaceAbove : spaceBelow));
    const left = Math.max(8, Math.min(r.left, window.innerWidth - 280));
    setStyle(up ? { left, bottom: window.innerHeight - r.top + 4, maxHeight } : { left, top: r.bottom + 4, maxHeight });
  }, [anchor]);
  useLayoutEffect(() => {
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor?.contains(t)) return;
      onClose();
    };
    document.addEventListener('mousedown', down);
    return () => document.removeEventListener('mousedown', down);
  }, [anchor, onClose]);
  return <div ref={ref} className="cmp-pop" style={style} role="listbox" aria-label={label}>{children}</div>;
}
