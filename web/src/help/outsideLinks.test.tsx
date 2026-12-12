import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { render, screen, cleanup } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import HelpMarkdown from './Markdown';
import { findLinks, parseHref } from './format';

// Learning links: the first outside links in Help. cd web && NODE_ENV=test npx vitest run src/help/outsideLinks.test.tsx
afterEach(() => cleanup());
const here = path.dirname(new URL(import.meta.url).pathname);
const files = [...fs.readdirSync(path.join(here, 'topics')).filter((f) => f.endsWith('.md')).map((f) => path.join(here, 'topics', f)), path.join(here, 'glossary.md')];
/**
 * Every address in a Help text that starts with http, found the way the help check finds links (findLinks: titles, a space after
 * "(" and nested parentheses included). Each must come out as an outside link (https), or the check names it.
 */
function outsideLinks(text: string): string[] {
  return findLinks(text.slice(0, 2_000_000)).filter((l) => /^\s*https?:/i.test(l.href)).map((l) => l.href.trim());
}
/** The sites Help may link to: Anthropic's course pages; docs pages are added when a link needs one. A new site is a decision, so it is added here on purpose. */
const ALLOWED_HOSTS = new Set(['academy.claude.com']);

describe('Help\'s outside links', () => {
  const all = files.flatMap((f) => outsideLinks(fs.readFileSync(f, 'utf8')).map((url) => ({ f: path.basename(f), url })));
  it('are there (Learn Claude Code), every one https, with no sign-in part, on a site Help has chosen to link to', () => {
    expect(all.length).toBeGreaterThanOrEqual(3);
    for (const { f, url } of all) {
      expect(url, `${f}: ${url}`).toMatch(/^https:\/\//);
      const u = new URL(url);
      expect(u.username + u.password, url).toBe('');
      expect(ALLOWED_HOSTS.has(u.hostname), `${f}: ${u.hostname}`).toBe(true);
      expect(parseHref(url).kind, url).toBe('external'); // an http address would come out as 'bad' here, and the help check fails on it
    }
  });
  it('are found even with a title, a space after the bracket or brackets in the address', () => {
    expect(outsideLinks('[a](https://academy.claude.com/x "title") [b]( https://academy.claude.com/y ) [c](https://academy.claude.com/z_(1)) ![d](http://evil.example/p.png)')).toEqual([
      'https://academy.claude.com/x', 'https://academy.claude.com/y', 'https://academy.claude.com/z_(1)', 'http://evil.example/p.png',
    ]);
  });
  it('point at no private address (a LAN or Tailscale address, this machine)', () => {
    for (const { url } of all) expect(url).not.toMatch(/192\.168\.|\b100\.\d+\.\d+\.\d+|\.ts\.net|localhost|127\.0\.0\.1/i);
  });
});

describe('parseHref for outside addresses', () => {
  it('takes https, and refuses http, a sign-in part, other schemes and spaces; long junk costs nothing', () => {
    expect(parseHref('https://academy.claude.com/courses/claude-code-101').kind).toBe('external');
    expect(parseHref('https://example.org').kind).toBe('external');
    expect(parseHref('https://example.org/a?b=c#d').kind).toBe('external');
    for (const bad of ['http://academy.claude.com/x', 'https://user:pw@example.org/', 'https://user@example.org/', 'javascript:alert(1)', 'ftp://example.org/x', 'https://exa mple.org', 'https://', '//example.org/x', 'HTTP://example.org']) expect(parseHref(bad).kind, bad).toBe('bad');
    const t0 = performance.now();
    for (const junk of ['https://' + 'a'.repeat(1_000_000), 'https://x/' + 'a'.repeat(1_000_000), 'https://' + '@'.repeat(1_000_000), 'https://' + 'a/'.repeat(500_000)]) parseHref(junk);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe('the drawn link', () => {
  const ctx = { onGo: () => undefined, shots: {}, idPrefix: 't-' };
  it('is a plain link with an arrow that opens a new tab, with no opener and no referrer', () => {
    render(<FluentProvider theme={webLightTheme}><HelpMarkdown text="Read [Claude Code 101](https://academy.claude.com/courses/claude-code-101) first." ctx={ctx} /></FluentProvider>);
    const a = screen.getByRole('link', { name: /Claude Code 101/ }) as HTMLAnchorElement;
    expect(a.getAttribute('href')).toBe('https://academy.claude.com/courses/claude-code-101');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(a.textContent).toBe('Claude Code 101 ↗(opens in a new tab)');
    expect(screen.getByRole('link', { name: 'Claude Code 101 (opens in a new tab)' })).toBe(a); // a screen reader hears that it opens a new tab, and not the arrow
    expect(a.querySelector('[aria-hidden="true"]')?.textContent).toBe('↗');
  });
  it('is no link at all for an http address (shown as plain text)', () => {
    render(<FluentProvider theme={webLightTheme}><HelpMarkdown text="[nope](http://example.org/x)" ctx={ctx} /></FluentProvider>);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('nope')).toBeTruthy();
  });
});
