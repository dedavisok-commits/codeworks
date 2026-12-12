import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { createElement as h } from 'react';
import { fingerprint, scan } from './scan';

// The checker itself: it must find the problems it exists to find, and write them so that the line stays the same run to run.
afterEach(() => cleanup());

describe('scan', () => {
  it('finds a button with no name, an image with no alt text and an input with no label', async () => {
    const { container } = render(h('div', null, h('button', null, h('svg', { 'aria-hidden': 'true' })), h('img', { src: 'x.png' }), h('input', { type: 'text' })));
    const found = await scan(container);
    expect(found.some((p) => p.startsWith('button-name | button'))).toBe(true);
    expect(found.some((p) => p.startsWith('image-alt | img'))).toBe(true);
    expect(found.some((p) => p.startsWith('label | input[type=text]'))).toBe(true);
  });

  it('finds nothing wrong with named controls', async () => {
    const { container } = render(h('div', null, h('button', { 'aria-label': 'Close' }, h('svg', { 'aria-hidden': 'true' })), h('img', { src: 'x.png', alt: 'A chart' }), h('label', null, 'Name', h('input', { type: 'text' }))));
    expect(await scan(container)).toEqual([]);
  });

  it('numbers identical problems so each is its own line, and returns them sorted', async () => {
    const { container } = render(h('div', null, h('button', null), h('button', null), h('img', { src: 'a.png' })));
    const found = await scan(container);
    expect(found).toEqual([...found].sort());
    expect(new Set(found).size).toBe(found.length);
    expect(found.filter((p) => p.startsWith('button-name'))).toHaveLength(2);
    expect(found.filter((p) => p.startsWith('button-name')).some((p) => p.endsWith(' #2'))).toBe(true);
  });

  it('does not judge colour contrast (jsdom has no painting), so a pale grey text is not a problem here', async () => {
    const { container } = render(h('p', { style: { color: '#eee', background: '#fff' } }, 'Pale text'));
    expect(await scan(container)).toEqual([]);
  });
});

describe('fingerprint', () => {
  const el = (html: string) => { const d = document.createElement('div'); d.innerHTML = html; return d.firstElementChild as Element; };
  it('uses the name a reader would hear, with digits made # so a time or a count does not change the line', () => {
    expect(fingerprint(el('<button aria-label="Close window 12">x</button>'))).toBe('button "Close window #"');
    expect(fingerprint(el('<a href="#">Updated 5 min ago</a>'))).toBe('a "Updated # min ago"');
  });
  it('never uses an id or a class (the styling library makes them up), and says where an unnamed element sits instead', () => {
    const outer = el('<section aria-label="Errors"><div id="fui-1" class="r1abc"></div></section>');
    expect(fingerprint(outer.firstElementChild!)).toBe('div in "Errors"');
  });
  it('adds the role and the input type', () => {
    expect(fingerprint(el('<div role="separator" aria-label="Drag to size"></div>'))).toBe('div[role=separator] "Drag to size"');
    expect(fingerprint(el('<input type="checkbox">'))).toBe('input[type=checkbox]');
  });
});
