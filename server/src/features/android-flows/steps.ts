import { PACKAGE_RE } from '../../services/android/adb.js';
import { TYPED_RE, type Key, type Step, type Swipe } from './format.js';

/**
 * The fixed table that turns a step into adb arguments. Every command is an argument array (never a shell string on this
 * server); the few words that reach the phone's own shell (`input text`) are checked against TYPED_RE first, and a space
 * is sent as %s the way `input text` wants it. Nothing from a flow file is ever evaluated or put together as code.
 */

export const KEYCODES: Readonly<Record<Key, number>> = { back: 4, home: 3, enter: 66, tab: 61, delete: 67 };

/** What a `type` step sends: refuses anything outside TYPED_RE (it would reach the phone's shell). */
export function encodeTyped(text: string): string | null {
  return TYPED_RE.test(text) ? text.replace(/ /g, '%s') : null;
}

/** adb arguments after `-s <serial>`. */
export const cmd = {
  hasApp: (pkg: string): string[] | null => (PACKAGE_RE.test(pkg) ? ['shell', 'pm', 'path', pkg] : null),
  launch: (pkg: string): string[] | null => (PACKAGE_RE.test(pkg) ? ['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1'] : null),
  tap: (x: number, y: number): string[] => ['shell', 'input', 'tap', String(Math.trunc(x)), String(Math.trunc(y))],
  text: (text: string): string[] | null => { const e = encodeTyped(text); return e === null ? null : ['shell', 'input', 'text', e]; },
  key: (k: Key): string[] => ['shell', 'input', 'keyevent', String(KEYCODES[k])],
  swipe: (dir: Swipe, w: number, h: number): string[] => {
    const cx = Math.round(w / 2), cy = Math.round(h / 2), dx = Math.round(w * 0.3), dy = Math.round(h * 0.3);
    // "swipe up" moves the finger up (the page scrolls down), the way a person says it.
    const [x1, y1, x2, y2] = dir === 'up' ? [cx, cy + dy, cx, cy - dy] : dir === 'down' ? [cx, cy - dy, cx, cy + dy] : dir === 'left' ? [cx + dx, cy, cx - dx, cy] : [cx - dx, cy, cx + dx, cy];
    return ['shell', 'input', 'swipe', String(x1), String(y1), String(x2), String(y2), '300'];
  },
  size: (): string[] => ['shell', 'wm', 'size'],
  dump: (): string[] => ['exec-out', 'uiautomator', 'dump', '/dev/tty'],
  screenshot: (): string[] => ['exec-out', 'screencap', '-p'],
};

export const stepWord = (s: Step): string => Object.keys(s)[0];
