import { useSyncExternalStore } from 'react';

const KEY = 'cw-needs-dismissed';
const MAX = 300;
const listeners = new Set<() => void>();

function load(): string[] {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
}
let current: ReadonlySet<string> = new Set(load());

function save(next: string[]) {
  const trimmed = next.slice(-MAX);
  current = new Set(trimmed);
  try { localStorage.setItem(KEY, JSON.stringify(trimmed)); } catch { /* storage blocked */ }
  listeners.forEach((l) => l());
}

export function dismiss(...keys: string[]) { save([...current, ...keys.filter((k) => !current.has(k))]); }

// Other windows share the same list.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => { if (e.key === KEY) { current = new Set(load()); listeners.forEach((l) => l()); } });
}

export function useDismissed(): ReadonlySet<string> {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; }, () => current);
}
