/** mailto: links much longer than this get cut by some mail programs and browsers. */
export const MAILTO_MAX = 1800;

/**
 * The mailto: link, every part encoded, the body shortened when the whole link would be too long. CodeWorks sends no mail
 * itself: the link opens a ready draft in the person's own email program. Shared by every feature that hands over a draft;
 * it lives here, not in the rented-server tools (homeFeatures/clients), which the clean edition leaves out.
 */
export function mailtoLink(to: string, subject: string, body: string, max = MAILTO_MAX): string {
  const make = (b: string) => `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(b)}`;
  let link = make(body);
  if (link.length <= max) return link;
  let cut = body;
  while (cut.length > 0 && (link = make(cut + '\n…')).length > max) cut = cut.slice(0, Math.max(0, cut.length - Math.max(20, Math.ceil((link.length - max) / 3))));
  return link.length <= max ? link : make('');
}
