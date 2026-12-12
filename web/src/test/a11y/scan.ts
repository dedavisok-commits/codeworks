import axe from 'axe-core';

/**
 * Accessibility check of one drawn piece of CodeWorks (Help topic a11y-checks): runs
 * axe-core on a container and turns what it finds into short, stable lines the baseline can hold.
 *
 * What is checked: the WCAG 2.0, 2.1 and 2.2 level A and AA rules axe knows (its tags wcag2a, wcag2aa, wcag21a, wcag21aa,
 * wcag22aa). What is not: colour contrast (jsdom has no layout or painting, so axe can't judge it; see the Help topic) and
 * anything about a whole page (landmarks, the page title), because these checks look at one window at a time.
 */
export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] as const;
export const AXE_OFF = ['color-contrast', 'color-contrast-enhanced'] as const;

/** Collapses text for a fingerprint: digits become '#' (times, counts) and it is cut short, so a line stays the same run to run. */
function tidy(s: string | null | undefined, max = 32): string {
  return (s ?? '').replace(/\s+/g, ' ').replace(/\d+/g, '#').trim().slice(0, max);
}

/** What a person (or a screen reader) would call this element, as far as a fingerprint needs: label, title, placeholder, text. */
function nameHint(el: Element): string {
  return tidy(el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || el.getAttribute('alt') || el.textContent);
}

/** The nearest parent a reader could tell apart: one with a test id, a label, or a role. */
function placeHint(el: Element): string {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const t = p.getAttribute('data-testid') || p.getAttribute('aria-label') || p.getAttribute('role');
    if (t) return tidy(t, 24);
  }
  return '';
}

/**
 * A line for one element that does not depend on generated class names or ids (the styling library hashes them): its tag, role,
 * type, the name a reader would give it and, when that is empty, its nearest labelled parent.
 */
export function fingerprint(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const role = el.getAttribute('role');
  const type = tag === 'input' ? el.getAttribute('type') : null;
  const name = nameHint(el);
  const where = name ? '' : placeHint(el);
  return `${tag}${role ? `[role=${role}]` : ''}${type ? `[type=${type}]` : ''}${name ? ` "${name}"` : ''}${where ? ` in "${where}"` : ''}`;
}

/** One problem found: `<axe rule id> | <element fingerprint>`, with `#2`, `#3` after a second and third identical line. */
export type Problem = string;

/** Runs axe on the container and returns its problems, sorted, each line unique. */
export async function scan(container: Element): Promise<Problem[]> {
  const res = await axe.run(container, {
    runOnly: { type: 'tag', values: [...AXE_TAGS] },
    rules: Object.fromEntries(AXE_OFF.map((r) => [r, { enabled: false }])),
    iframes: false,
    resultTypes: ['violations'],
  });
  const seen = new Map<string, number>();
  const out: Problem[] = [];
  for (const v of res.violations) {
    for (const n of v.nodes) {
      const sel = n.target[0];
      let el: Element | null = null;
      try { el = typeof sel === 'string' ? container.ownerDocument.querySelector(sel) : null; } catch { /* a selector axe built that querySelector refuses */ }
      // An element that can't be found again gets a line that can never be in the baseline, so the run fails loudly. What axe
      // called it goes to the log, never into the line (its selectors hold generated class names).
      if (!el) process.stderr.write(`a11y: could not find the element axe reported for ${v.id}: ${String(sel).slice(0, 200)}\n`);
      const base = `${v.id} | ${el ? fingerprint(el) : '(unresolved)'}`;
      const k = (seen.get(base) ?? 0) + 1;
      seen.set(base, k);
      out.push(k === 1 ? base : `${base} #${k}`);
    }
  }
  return out.sort();
}
