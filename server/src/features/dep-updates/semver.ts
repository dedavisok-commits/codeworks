/**
 * Version steps for the Dependency updates feature: only plain releases (1.2.3, with a leading v allowed) are compared;
 * anything else (a pre-release, a branch, a date) is "can't tell", never guessed.
 */
export type Step = 'patch' | 'minor' | 'major';
const PLAIN = /^v?(\d{1,9})\.(\d{1,9})(?:\.(\d{1,9}))?$/;

export function parts(v: string): [number, number, number] | null {
  const m = PLAIN.exec(v.slice(0, 40));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}
export const clean = (v: string): string | null => (parts(v) ? v.replace(/^v/, '') : null);

/** How far `latest` is ahead of `current`: null when it is not ahead, or either is not a plain release. */
export function stepOf(current: string, latest: string): Step | null {
  const a = parts(current), b = parts(latest);
  if (!a || !b) return null;
  if (b[0] !== a[0]) return b[0] > a[0] ? 'major' : null;
  if (b[1] !== a[1]) return b[1] > a[1] ? 'minor' : null;
  return b[2] > a[2] ? 'patch' : null;
}

/** The lowest version a range names ("^1.2.3", "~2.0", ">=3.1 <4", "1.x" has none): null when it names none plainly. */
export function floorOf(range: string): string | null {
  const m = /^\s*(?:[\^~]|>=|=)?\s*v?(\d{1,9}\.\d{1,9}(?:\.\d{1,9})?)(?![\w.*-])/.exec(range.slice(0, 80));
  return m ? m[1] : null;
}
