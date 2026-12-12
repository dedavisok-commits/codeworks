import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { FluentProvider, webDarkTheme } from '@fluentui/react-components';
import { RichText } from './shared';
import { mdBlocks } from '../../help/format';

// Claude's replies in the Conversation window: tables, lists, bold and the rest show formatted, as React nodes only.
// cd web && NODE_ENV=test npx vitest run src/win/views/richtext.test.tsx
afterEach(() => cleanup());
const show = (text: string) => render(<FluentProvider theme={webDarkTheme}><RichText text={text} /></FluentProvider>).container;
const cellsOf = (c: HTMLElement) => [...c.querySelectorAll('tr')].map((r) => [...r.children].map((x) => x.textContent));

describe('RichText', () => {
  it('draws a Claude-style table with a |---|---|---| divider as a real table', () => {
    const c = show('Here:\n\n| Name | Size | Note |\n|---|---|---|\n| a | 1 | **big** |\n| b | 2 | `x` |\n');
    expect(cellsOf(c)).toEqual([['Name', 'Size', 'Note'], ['a', '1', 'big'], ['b', '2', 'x']]);
    expect(c.querySelector('td b')?.textContent).toBe('big');
    expect(c.querySelector('[data-testid="rich-table"]')).not.toBeNull();
    expect(c.textContent).not.toContain('|');
  });
  it('reads alignment from the divider colons, and 1-dash dividers', () => {
    const b = mdBlocks('| a | b | c |\n|:-|-:|:-:|\n| 1 | 2 | 3 |')[0];
    expect(b.t === 'table' && b.align).toEqual(['left', 'right', 'center']);
    expect(mdBlocks('| a | b |\n|-|-|\n| 1 | 2 |')[0].t).toBe('table');
    expect(mdBlocks('| a | b |\n| :-- | --: |\n| 1 | 2 |')[0].t).toBe('table');
    const c = show('| a | b |\n|:-|-:|\n| 1 | 2 |');
    expect((c.querySelectorAll('td')[1] as HTMLElement).style.textAlign).toBe('right');
  });
  it('pads and trims ragged rows without crashing', () => {
    const c = show('| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |');
    expect(cellsOf(c)).toEqual([['a', 'b'], ['1', ''], ['1', '2']]);
  });
  it('shows bold, italic and inline code, and a nested list', () => {
    const c = show('**b** and *i* and `c`\n\n- one\n  - two\n    - three\n1. first\n2. second');
    expect(c.querySelector('b')?.textContent).toBe('b');
    expect(c.querySelector('i')?.textContent).toBe('i');
    expect(c.querySelector('code')?.textContent).toBe('c');
    expect(c.querySelectorAll('ul').length).toBe(3);
    expect(c.querySelector('ul ul ul li')?.textContent).toBe('three');
    expect(c.querySelectorAll('ol li').length).toBe(2);
  });
  it('keeps single newlines inside a paragraph', () => {
    const c = show('line one\nline two\nline three');
    expect(c.querySelectorAll('div > div').length).toBeGreaterThan(0);
    expect(c.textContent).toBe('line one\nline two\nline three');
  });
  it('links only http(s) addresses; javascript: and paths stay text', () => {
    const c = show('[ok](https://example.com/x) [bad](javascript:alert(1)) [rel](/etc/passwd) [help](help:home)');
    const links = [...c.querySelectorAll('a')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.com/x']);
    expect(links[0].getAttribute('target')).toBe('_blank');
    expect(links[0].getAttribute('rel')).toBe('noopener noreferrer');
    expect(c.textContent).toContain('bad');
    expect(c.textContent).not.toContain('javascript');
  });
  it('shows <script> and html as plain text', () => {
    const c = show('<script>alert(1)</script> and <img src=x onerror=alert(1)>\n\n| <b>x</b> |\n|---|\n| <i>y</i> |');
    expect(c.querySelector('script')).toBeNull();
    expect(c.querySelector('img')).toBeNull();
    expect(c.querySelector('th b, td i')).toBeNull();
    expect(c.textContent).toContain('<script>alert(1)</script>');
    expect(c.textContent).toContain('<b>x</b>');
  });
  it('keeps code blocks as code blocks', () => {
    const c = show('before\n\n```bash\nls -la\n```\n\nafter');
    expect(c.querySelector('pre')?.textContent).toBe('ls -la');
  });
  it('keeps the indentation of an unfenced tree in the conversation, but not in Help', () => {
    const b = mdBlocks('Tree:\n  src/\n    a.ts', 1, '\n')[0];
    expect(b.t === 'p' && b.text).toBe('Tree:\n  src/\n    a.ts');
    const h = mdBlocks('Tree:\n  src/\n    a.ts')[0];
    expect(h.t === 'p' && h.text).toBe('Tree: src/ a.ts');
    expect(show('Tree:\n  src/\n    a.ts').textContent).toBe('Tree:\n  src/\n    a.ts');
  });
  it('keeps a # that ends a heading word, and drops a closing run after a space', () => {
    const t = (md: string) => { const b = mdBlocks(md)[0]; return b.t === 'h' ? b.text : null; };
    expect(t('## Using C#')).toBe('Using C#');
    expect(t('## Using C# ##')).toBe('Using C#');
    expect(t('## Title ##')).toBe('Title');
    expect(t('# Plain')).toBe('Plain');
  });
  it('reads a list item whose children are indented, with and without blank lines (no spread over many lines)', () => {
    const many = Array.from({ length: 150000 }, () => '  x').join('\n');
    const b = mdBlocks(`- item\n${many}`)[0];
    expect(b.t).toBe('list');
    const n = mdBlocks('- a\n\n  para\n\n    deeper\n- b')[0];
    expect(n.t === 'list' && n.items.length).toBe(2);
  });
});
