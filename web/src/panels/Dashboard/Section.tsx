import type { ReactNode } from 'react';

function stored(id: string, dflt: boolean): boolean {
  try { const v = localStorage.getItem(`cw-dash-${id}`); return v === null ? dflt : v === '1'; } catch { return dflt; }
}

/** A collapsible dashboard section: title, one line of help text, optional count, remembered open state. */
export default function Section({ id, title, help, count, defaultOpen = true, children }: { id: string; title: string; help: string; count?: ReactNode; defaultOpen?: boolean; children: ReactNode }) {
  return (
    <details className="dsec" open={stored(id, defaultOpen)} onToggle={(e) => { try { localStorage.setItem(`cw-dash-${id}`, e.currentTarget.open ? '1' : '0'); } catch { /* blocked */ } }}>
      <summary><h2>{title}</h2><span className="help">{help}</span>{count !== undefined && <span className="count">{count}</span>}</summary>
      <div className="dbody">{children}</div>
    </details>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="muted" style={{ fontSize: 13, padding: '6px 2px' }}>{children}</div>;
}
