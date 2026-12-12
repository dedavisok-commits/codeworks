import { describe, it, expect } from 'vitest';
import { assemble, localPath, mimeOf, MAX_MISSING, type AssembleFile } from '../src/lib/artifactAssemble.js';
import { scanHtml } from '../src/lib/htmlScan.js';
import { pageTitle } from '../src/services/artifacts.js';
import { expectFast } from './helpers/timing.js';

// The Artifacts window puts a version's own files into its page as data: addresses (lib/artifactAssemble.ts).

const f = (p: string, text: string, contentType?: string): AssembleFile => ({ path: p, data: Buffer.from(text), contentType });
const b64 = (t: string) => Buffer.from(t).toString('base64');
const uri = (type: string, t: string) => `data:${type};base64,${b64(t)}`;

describe('localPath', () => {
  it('drops ./, query and hash, and resolves . and .. against a folder', () => {
    expect(localPath('./a.png')).toBe('a.png');
    expect(localPath('img/./a.png?v=2#x')).toBe('img/a.png');
    expect(localPath('../fonts/f.woff2', 'css/sub')).toBe('css/fonts/f.woff2');
    expect(localPath('a%20b.png')).toBe('a b.png');
  });
  it('is null for anything that is not a local reference or climbs out', () => {
    for (const r of ['', '#top', '/abs/a.png', 'https://x.test/a.png', '//x.test/a.png', 'data:image/png;base64,AAAA', 'mailto:a@b.c', 'javascript:1', '../a.png', '?q=1']) expect(localPath(r), r).toBeNull();
  });
});

describe('assemble', () => {
  it('fills src, href, poster and data attributes with data: addresses', () => {
    const files = [f('a.png', 'PNG', 'image/png'), f('s.css', 'body{}'), f('v.mp4', 'MP4'), f('d.pdf', 'PDF')];
    const r = assemble('<img src="a.png"><link rel=stylesheet href=\'./s.css\'><video poster="a.png" src="v.mp4"></video><object data="d.pdf"></object>', files);
    expect(r.html).toContain(`src="${uri('image/png', 'PNG')}"`);
    expect(r.html).toContain(`href='${uri('text/css', 'body{}')}'`);
    expect(r.html).toContain(`poster="${uri('image/png', 'PNG')}"`);
    expect(r.html).toContain(`src="${uri('video/mp4', 'MP4')}"`);
    expect(r.html).toContain(`data="${uri('application/pdf', 'PDF')}"`);
    expect(r.missing).toEqual([]);
  });

  it('matches with a ./ prefix, a query and a hash dropped', () => {
    const r = assemble('<img src="./img/a.png?x=1#y">', [f('img/a.png', 'P', 'image/png')]);
    expect(r.html).toBe(`<img src="${uri('image/png', 'P')}">`);
  });

  it('fills srcset entries and keeps their descriptors', () => {
    const r = assemble('<img srcset="a.png 1x, b.png 2x,https://x.test/c.png 3x">', [f('a.png', 'A', 'image/png'), f('b.png', 'B', 'image/png')]);
    expect(r.html).toBe(`<img srcset="${uri('image/png', 'A')} 1x, ${uri('image/png', 'B')} 2x,https://x.test/c.png 3x">`);
  });

  it('fills url(...) in <style> blocks and style attributes, quoted or not', () => {
    const files = [f('a.png', 'A', 'image/png'), f('b.png', 'B', 'image/png')];
    const r = assemble('<style>.x{background:url("a.png")} .y{background:url(b.png?z)}</style><p style="background:url(\'a.png\')">', files);
    expect(r.html).toContain(`.x{background:url(${uri('image/png', 'A')})}`);
    expect(r.html).toContain(`.y{background:url(${uri('image/png', 'B')})}`);
    expect(r.html).toContain(`style="background:url(${uri('image/png', 'A')})"`);
  });

  it("resolves a style sheet's own url(...) against its folder and fills it before the sheet is encoded", () => {
    const css = '@font-face{src:url(../fonts/f.woff2)} .a{background:url(i.png)}';
    const r = assemble('<link rel="stylesheet" href="css/s.css">', [f('css/s.css', css), f('fonts/f.woff2', 'FONT'), f('css/i.png', 'IMG', 'image/png')]);
    const m = /href="data:text\/css;base64,([^"]+)"/.exec(r.html);
    expect(m).not.toBeNull();
    const sheet = Buffer.from(m![1], 'base64').toString('utf8');
    expect(sheet).toContain(`url(${uri('font/woff2', 'FONT')})`);
    expect(sheet).toContain(`url(${uri('image/png', 'IMG')})`);
  });

  it('survives style sheets that name each other', () => {
    const r = assemble('<link href="a.css">', [f('a.css', '@x{background:url(b.css)}'), f('b.css', '@x{background:url(a.css)}')]);
    expect(r.html).toContain('data:text/css;base64,');
  });

  it('leaves absolute addresses, data: and root paths alone, and lists local ones that are not stored', () => {
    const html = '<img src="https://x.test/a.png"><img src="data:image/png;base64,AAAA"><img src="/root.png"><a href="#top">t</a><img src="nope.png"><img src="img/gone.png?v=1"><img src="nope.png">';
    const r = assemble(html, [f('a.png', 'A')]);
    expect(r.html).toBe(html);
    expect(r.missing).toEqual(['nope.png', 'img/gone.png']);
  });

  it('uses the recorded content type, else the extension', () => {
    expect(assemble('<img src="a.bin">', [f('a.bin', 'X', 'image/webp')]).html).toContain('data:image/webp;base64,');
    expect(assemble('<img src="a.svg">', [f('a.svg', 'X')]).html).toContain('data:image/svg+xml;base64,');
    expect(assemble('<img src="a.svg">', [f('a.svg', 'X', 'bad type"><script>')]).html).toContain('data:image/svg+xml;base64,');
    expect(mimeOf('x.unknownext')).toBe('application/octet-stream');
  });

  it('does not touch attributes that merely look like src inside other attribute names or text', () => {
    const html = '<p data-src="a.png" title="src=a.png">src="a.png"</p>';
    expect(assemble(html, [f('a.png', 'A')]).html).toBe(html);
  });
});

describe('assemble reads the page the way a browser does', () => {
  const A = () => [f('a.png', 'A', 'image/png')];
  const IN = uri('image/png', 'A');

  it('leaves references in comments, scripts, textareas, titles and other raw text alone', () => {
    for (const html of [
      '<!-- <img src="a.png"> -->', '<!--><img src="x.png">', '<script>document.write(\'<img src="a.png">\')</script>',
      '<textarea><img src="a.png"></textarea>', '<title><img src="a.png"></title>', '<xmp><img src="a.png"></xmp>',
      '<noscript><img src="a.png"></noscript>', '<iframe><img src="a.png"></iframe>', '<plaintext><img src="a.png"></plaintext><img src="a.png">',
      '<!doctype html src="a.png">', '<?x src="a.png">', '</p src="a.png">', '<img src="a.png"', '<img alt="x src=a.png>',
    ]) expect(assemble(html, A()).html, html).toBe(html);
    // <!--> and <!---> end at once, --!> ends a comment too, and the text after them is markup again.
    expect(assemble('<!--><img src="a.png">', A()).html).toBe(`<!--><img src="${IN}">`);
    expect(assemble('<!---><img src="a.png">', A()).html).toBe(`<!---><img src="${IN}">`);
    expect(assemble('<!-- x --!><img src="a.png">', A()).html).toBe(`<!-- x --!><img src="${IN}">`);
    expect(assemble('<!-- -- > still --><img src="a.png">', A()).html).toBe(`<!-- -- > still --><img src="${IN}">`);
    // A raw-text element ends only at its own end tag.
    expect(assemble('<script>"</scriptx>"</script ><img src=a.png>', A()).html).toBe(`<script>"</scriptx>"</script ><img src="${IN}">`);
    expect(assemble('<STYLE>.a{background:url(a.png)}</Style><img src="a.png">', A()).html).toBe(`<STYLE>.a{background:url(${IN})}</Style><img src="${IN}">`);
  });

  it('reads attributes as the tokenizer does: any case, quotes holding > and spaces, the first of a repeated name', () => {
    expect(assemble('<IMG SRC="a.png">', A()).html).toBe(`<IMG SRC="${IN}">`);
    expect(assemble('<img title="a > b" src=a.png>', A()).html).toBe(`<img title="a > b" src="${IN}">`);
    expect(assemble('<img src="x.png" src="a.png">', A()).html).toBe('<img src="x.png" src="a.png">');
    expect(assemble('<img src src="a.png">', A()).html).toBe('<img src src="a.png">');
    expect(assemble('<img/src="a.png"/>', A()).html).toBe(`<img/src="${IN}"/>`);
    expect(assemble('<img data-src="a.png" src = \'a.png\'>', A()).html).toBe(`<img data-src="a.png" src = '${IN}'>`);
    // An end tag's attributes are read past, so a quoted '>' in one doesn't end it early.
    expect(assemble('</div title=">"><img src="a.png">', A()).html).toBe(`</div title=">"><img src="${IN}">`);
    // An unquoted style value that holds a double quote is put in single quotes.
    expect(assemble('<p style=background:url(a.png)x">', A()).html).toBe(`<p style='background:url(${IN})x"'>`);
  });

  it('lists a missing reference once, and at most MAX_MISSING of them', () => {
    const html = Array.from({ length: MAX_MISSING + 50 }, (_, i) => `<img src="m${i}.png"><img src="m${i}.png">`).join('');
    const r = assemble(html, []);
    expect(r.missing).toHaveLength(MAX_MISSING);
    expect(new Set(r.missing).size).toBe(MAX_MISSING);
  });
});

describe('assemble keeps to its size budget', () => {
  it('stops filling a reference that would take the page past the budget and lists it as missing', () => {
    const big = f('big.png', 'x'.repeat(30), 'image/png');
    const one = uri('image/png', 'x'.repeat(30)).length;
    const html = '<img src="big.png"><img src="big.png"><img src="big.png">';
    const r = assemble(html, [big], { maxBytes: html.length + 2 * (one - 'big.png'.length) });
    expect(r.html.split('data:image/png').length - 1).toBe(2);
    expect(r.html.endsWith('<img src="big.png">')).toBe(true);
    expect(r.missing).toEqual(['big.png']);
    expect(Buffer.byteLength(r.html)).toBeLessThanOrEqual(html.length + 2 * (one - 'big.png'.length));
  });

  it('a 3 KB page naming a 1 MiB file 200 times never builds the huge page', () => {
    const page = 'x'.repeat(3000) + '<img src=a.png>'.repeat(200);
    const data = Buffer.alloc(1024 * 1024, 1);
    let r!: ReturnType<typeof assemble>;
    // The best of up to 5 runs under 8 s (helpers/timing.ts): a busy box stalls one run, while building the huge page
    // (200 copies of 1 MiB) is slow on every run.
    expectFast('assemble', () => { r = assemble(page, [{ path: 'a.png', data, contentType: 'image/png' }]); }, 8000);
    const bytes = Buffer.byteLength(r.html);
    expect(bytes).toBeLessThanOrEqual(24 * 1024 * 1024);
    expect(bytes).toBeGreaterThan(20 * 1024 * 1024); // as many as fit (17 copies of 1.4 MB)
    expect(r.missing).toEqual(['a.png']);
  });

  it("keeps a style sheet's own references within the room its data: address has", () => {
    const sheet = f('s.css', '.a{background:url(big.png)} .b{background:url(big.png)}');
    const big = f('big.png', 'y'.repeat(300), 'image/png');
    const r = assemble('<link href="s.css">', [sheet, big], { maxBytes: 1000 });
    expect(Buffer.byteLength(r.html)).toBeLessThanOrEqual(1000);
    expect(r.missing).toContain('big.png');
    // Too little room for the sheet at all: left as written.
    expect(assemble('<link href="s.css">', [sheet, big], { maxBytes: 50 }).html).toBe('<link href="s.css">');
  });
});

describe('hostile pages finish in linear time', () => {
  const MB = 1024 * 1024;
  const fill = (unit: string, size = 4 * MB) => unit.repeat(Math.ceil(size / unit.length));
  const cases: Array<[string, string]> = [
    ["'<a'.repeat", fill('<a')],
    ['unterminated double quote', '<a b="' + fill('x')],
    ['unterminated single quote', "<a b='" + fill('x')],
    ['many unterminated quotes', fill('<a b="')],
    ["'<style>'.repeat", fill('<style>')],
    ["'<title>'.repeat", fill('<title>')],
    ['a title with many near end tags', '<title>' + fill('</titl')],
    ['a script with many near end tags', '<script>' + fill('</scrip')],
    ['a long attribute run', '<img ' + fill('a ')],
    ['a long run of valued attributes', '<img ' + fill('src=a.png ')],
    ['a long run of quoted attributes', '<p ' + fill('x="y" ')],
    ["'<!--'.repeat", fill('<!--')],
    ["'<!-- -'.repeat", fill('<!-- -')],
    ['a comment of dashes', '<!--' + fill('-!')],
    ["'<!---'.repeat", fill('<!---')],
    ["'</'.repeat", fill('</')],
    ["'<!'.repeat", fill('<!')],
    ["'<?'.repeat", fill('<?')],
    ['url( in a style element', '<style>' + fill('url(')],
    ['url(" in a style element', '<style>' + fill('url("')],
    ["url(' then spaces in a style element", '<style>' + fill("url('a'" + ' '.repeat(50))],
    ['url(a then spaces in a style attribute', '<p style="' + fill('url(a    ') + '">'],
    ['a long srcset', '<img srcset="' + fill('a.png 1x,') + '">'],
    ['a long srcset with spaces', '<img srcset="' + fill('a.png  ') + '">'],
    ['a long unquoted value', '<img src=' + fill('a')],
    ['300k distinct missing references', fill('<img src=m', 1)
      + Array.from({ length: 300_000 }, (_, i) => `<img src=m${i}>`).join('')],
  ];
  const files = [f('a.png', 'A', 'image/png')];
  for (const [name, html] of cases) {
    it(`${name} (${(html.length / MB).toFixed(1)} MB)`, () => {
      // Linear passes take tens of ms here; the old quadratic and cubic ones took minutes to hours on every run. The best of
      // up to 5 runs under 6 s (helpers/timing.ts) leaves room for a loaded box (check.sh runs every suite at once, load 20
      // to 50) and still fails anything that isn't linear.
      expectFast(name, () => { assemble(html, files); pageTitle(html); }, 6000);
    });
  }

  it('the scanner reports raw text and tags in page order and stops when asked', () => {
    const seen: string[] = [];
    scanHtml('<p><title>T</title><b><style>s</style>', {
      onTag: (n) => { seen.push(`tag:${n}`); },
      onRawText: (n, s, e) => { seen.push(`raw:${n}:${e - s}`); return n === 'title' ? false : undefined; },
    });
    expect(seen).toEqual(['tag:p', 'tag:title', 'raw:title:1']);
  });
});

