/**
 * Does the text hold a control, invisible or direction-changing character (other than tab and line breaks)? The same ranges as
 * server/src/lib/promptData.ts (hasUnsafeChar); a server test checks that the two agree on every code point. Used for text that
 * arrives from outside CodeWorks, such as a start link's message: it is refused whole, so nothing hidden reaches the first-message box.
 */
const RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x001f], [0x007f, 0x009f], [0x00ad, 0x00ad], [0x034f, 0x034f], [0x061c, 0x061c], [0x115f, 0x1160], [0x17b4, 0x17b5], [0x180b, 0x180f],
  [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0x2800, 0x2800], [0x3164, 0x3164], [0xfe00, 0xfe0f], [0xfeff, 0xfeff], [0xffa0, 0xffa0],
  [0xfff0, 0xfffb], [0x1d173, 0x1d17a], [0xe0000, 0xe007f],
];
export const isUnsafeCodePoint = (cp: number): boolean => RANGES.some(([lo, hi]) => cp >= lo && cp <= hi);

export function hasUnsafeText(text: string, allow = '\t\n\r'): boolean {
  for (const ch of text) if (!allow.includes(ch) && isUnsafeCodePoint(ch.codePointAt(0) ?? 0)) return true;
  return false;
}
