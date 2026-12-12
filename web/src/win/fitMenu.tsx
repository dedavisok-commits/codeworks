import { cloneElement, useEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode, type Ref } from 'react';
import { Menu, MenuPopover, MenuTrigger, type MenuProps } from '@fluentui/react-components';

// Long menus (every kind of window, the window groups, the window's own items) are taller than the room on either side
// of their button on many screens. Left to Fluent, the menu flips to the side with more room and still runs off the
// screen there (the window ▾ menu of a window in the bottom row opened off the top, 2026-11-23). Fluent's own autoSize
// can't be used: under CodeWorks' page zoom (html { zoom }, Shell.tsx useWinChrome) it sizes the menu in screen pixels,
// which the zoom then grows, and the whole page scrolled (2026-10-30). So the side and the height are worked out here
// when the menu opens (and again if the page changes size while it is open): the side with more room, and a height that
// fits it, in the zoomed page's own pixels.

/** Room kept free between the menu and the screen's edge, in screen pixels. */
export const MENU_EDGE = 8;

export interface MenuFit { position: 'above' | 'below'; maxHeight: number }

/**
 * Where a menu opened from a button at `rect` (screen pixels, as getBoundingClientRect gives them on the zoomed page)
 * goes on a screen `viewportHeight` high, and how tall it may be in page pixels (screen pixels divided by the zoom):
 * below the button unless there is more room above it. Never taller than that room, however little there is.
 */
export function fitMenu(rect: { top: number; bottom: number }, viewportHeight: number, zoom: number): MenuFit {
  const below = viewportHeight - rect.bottom - MENU_EDGE;
  const above = rect.top - MENU_EDGE;
  const position = below >= above ? 'below' : 'above';
  const room = position === 'below' ? below : above;
  return { position, maxHeight: Math.max(1, Math.floor(room / (zoom > 0 ? zoom : 1))) };
}

/** The page zoom the text size sets (Shell.tsx useWinChrome); 1 when there is none. */
export function pageZoom(): number {
  const z = parseFloat(getComputedStyle(document.documentElement).zoom);
  return Number.isFinite(z) && z > 0 ? z : 1;
}

/**
 * A root menu that always fits on the screen: `trigger` is its button (it gets the ref), `children` its MenuList. When
 * it opens it goes on the side of the button with more room, no taller than that room, and scrolls inside itself; it is
 * pinned there (no flip across the button when its items change while it is open). Its own state, so opening it
 * re-renders only the menu, never the window or page around it.
 */
export function FitMenu({ trigger, children, testId }: { trigger: ReactElement<{ ref?: Ref<HTMLElement> }>; children: ReactNode; testId?: string }) {
  const triggerRef = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [fit, setFit] = useState<MenuFit | null>(null);
  const measure = () => {
    const el = triggerRef.current;
    if (!el) return;
    const next = fitMenu(el.getBoundingClientRect(), window.innerHeight, pageZoom());
    setFit((f) => (f && f.position === next.position && f.maxHeight === next.maxHeight ? f : next));
  };
  const onOpenChange: MenuProps['onOpenChange'] = (_e, d) => {
    setOpen(d.open);
    if (d.open) measure();
  };
  // The page changing size (or the text size's zoom with it) while the menu is open: fit it again.
  useEffect(() => {
    if (!open) return;
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  });
  const popoverStyle: CSSProperties = {
    boxSizing: 'border-box',
    maxHeight: fit ? `${fit.maxHeight}px` : 'calc(100vh / var(--cw-scale, 1) - 24px)',
    overflowY: 'auto',
  };
  return (
    <Menu onOpenChange={onOpenChange} positioning={{ position: fit?.position ?? 'below', align: 'start', pinned: !!fit }}>
      <MenuTrigger disableButtonEnhancement>{cloneElement(trigger, { ref: triggerRef })}</MenuTrigger>
      <MenuPopover data-testid={testId} style={popoverStyle}>{children}</MenuPopover>
    </Menu>
  );
}
