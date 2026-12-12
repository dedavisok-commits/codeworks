import { useEffect, useState, type RefObject } from 'react';

/**
 * Is this window short? Measured on the window itself, never from a layout's name: the standard layout gives the
 * Conversation window a smaller spot than the old ones, and on a tablet the on-screen keyboard takes about 40% of the page
 * from under it. `limit` is in the window's own pixels. A window that isn't showing (a tab behind another in its group)
 * has no height, and keeps the answer it had, so bringing it to the front never makes it jump.
 */
export const isShort = (height: number, limit: number, was: boolean) => (height > 0 ? height < limit : was);

export function useShortWindow(ref: RefObject<HTMLElement | null>, limit: number): boolean {
  const [short, setShort] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setShort((was) => isShort(el.clientHeight, limit, was));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, limit]);
  return short;
}
