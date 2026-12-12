import { describe, it, expect } from 'vitest';
import { SEAL_ALLOW, SEAL_CSP, SEAL_FRAME_CSP, escapeHtml, markdownPage, newSealToken, noDeclarativeShadow, sealGuard, sealHead, sealPage } from './sealedPage';

const HEAD = sealHead();
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const cspMetas = (d: Document) => [...d.querySelectorAll('meta[http-equiv="Content-Security-Policy" i]')] as HTMLMetaElement[];

describe('sealPage', () => {
  it('uses the contract policy, word for word', () => {
    expect(SEAL_CSP).toBe("default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net/npm/ https://unpkg.com https://cdn.tailwindcss.com https://code.jquery.com; style-src 'unsafe-inline' data: https://fonts.googleapis.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net/npm/ https://unpkg.com; font-src data: https://fonts.gstatic.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net/npm/ https://unpkg.com; img-src data: blob:; media-src data: blob:; worker-src blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; manifest-src 'none'");
  });

  it("the frame attribute's policy is the same but lets a <base> point at about: (for ours)", () => {
    expect(SEAL_FRAME_CSP).toBe(SEAL_CSP.replace("base-uri 'none'", 'base-uri about:'));
    expect(SEAL_FRAME_CSP).toContain('base-uri about:');
    expect(SEAL_FRAME_CSP).not.toContain("base-uri 'none'");
  });

  it('puts the seal before every byte of a page with no doctype', () => {
    const out = sealPage('<p>hi</p>', 'html');
    expect(out.startsWith(HEAD)).toBe(true);
    expect(out.slice(HEAD.length)).toBe('<p>hi</p>');
  });

  it("replaces a leading doctype with its own (in any case, with public ids, over lines)", () => {
    expect(sealPage('<!DOCTYPE html><html><body>x</body></html>', 'html')).toBe(HEAD + '<html><body>x</body></html>');
    expect(sealPage('<!doctype html PUBLIC "-//W3C//DTD HTML 4.01//EN"\n "http://www.w3.org/TR/html4/strict.dtd">\n<p>x', 'html')).toBe(HEAD + '\n<p>x');
  });

  it('strips a byte-order mark and leading whitespace, which would otherwise push a meta into <body>', () => {
    expect(sealPage('\uFEFF<!doctype html><p>x', 'html')).toBe(HEAD + '<p>x');
    expect(sealPage('\uFEFF\uFEFF \n\t<!doctype html><p>x', 'html')).toBe(HEAD + '<p>x');
    expect(sealPage('\uFEFFtext first', 'html')).toBe(HEAD + 'text first');
  });

  it('keeps leading comments after the seal, including ones a parser ends early', () => {
    for (const page of ['<!-- note --><!doctype html><p>x', '<!--><script>evil()</script>-->', '<!-- --!><script>evil()</script> -->', '<!---><meta http-equiv="refresh" content="0;url=https://x.test">']) {
      const out = sealPage(page, 'html');
      expect(out.startsWith(HEAD)).toBe(true);
      expect(out.slice(HEAD.length)).toBe(page);
      // Parsed, the policy is the first thing in <head>; every script but the tripwire comes after it.
      const d = parse(out);
      const [base, csp] = [...d.head.children];
      expect(base.outerHTML).toBe('<base href="about:srcdoc">');
      expect(csp.getAttribute('http-equiv')).toBe('Content-Security-Policy');
      expect(csp.getAttribute('content')).toBe(SEAL_CSP);
      const scripts = [...d.querySelectorAll('script')];
      expect(scripts[0].textContent).toContain('MessageChannel');
    }
  });

  it("doesn't take a doctype that only appears after a comment (the parser ignores that one)", () => {
    expect(sealPage('<!-- c --><!DOCTYPE html><p>x', 'html')).toBe(HEAD + '<!-- c --><!DOCTYPE html><p>x');
  });

  it("puts the page's own CSP meta, <base> and referrer meta after ours, and keeps them in <head>", () => {
    const page = '<!doctype html><html lang="en" data-theme="dark"><head><meta http-equiv="Content-Security-Policy" content="default-src *"><base href="https://evil.test/"><meta name="referrer" content="unsafe-url"><title>T</title></head><body class="b">x</body></html>';
    const d = parse(sealPage(page, 'html'));
    const metas = cspMetas(d);
    expect(metas.map((m) => m.content)).toEqual([SEAL_CSP, 'default-src *']);
    expect(metas.every((m) => m.parentElement === d.head)).toBe(true);
    const order = [...d.head.children].map((e) => e.tagName.toLowerCase() + (e.getAttribute('http-equiv') ? `:${e.getAttribute('http-equiv')}` : '') + (e.getAttribute('name') ? `:${e.getAttribute('name')}` : ''));
    expect(order.slice(0, 5)).toEqual(['base', 'meta:Content-Security-Policy', 'meta:referrer', 'meta:x-dns-prefetch-control', 'script']);
    expect(order.lastIndexOf('base')).toBeGreaterThan(4);
    // The first <base> sets the document's base address: ours.
    expect(d.querySelector('base')?.getAttribute('href')).toBe('about:srcdoc');
    // The page's <html> and <body> attributes still land on the page's elements.
    expect(d.documentElement.getAttribute('lang')).toBe('en');
    expect(d.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(d.body.className).toBe('b');
    expect(d.title).toBe('T');
    expect(d.compatMode).toBe('CSS1Compat');
  });

  it('the seal is in <head> even for a page that starts with body content or text', () => {
    for (const page of ['<div>first</div><script>x()</script>', 'plain text', '<body onload="x()"><p>y']) {
      const d = parse(sealPage(page, 'html'));
      expect(cspMetas(d)[0].parentElement).toBe(d.head);
      expect(d.compatMode).toBe('CSS1Compat');
    }
  });

  it('sets no-referrer and turns DNS prefetching off', () => {
    const d = parse(sealPage('<p>x', 'html'));
    expect(d.querySelector('meta[name="referrer"]')?.getAttribute('content')).toBe('no-referrer');
    expect(d.querySelector('meta[http-equiv="x-dns-prefetch-control"]')?.getAttribute('content')).toBe('off');
  });

  it('a markdown page is escaped text in a <pre>, never markup', () => {
    const md = '# Title\n<script>alert(1)</script> & <img src=x onerror=y> "q" \'s\'';
    const out = sealPage(md, 'md');
    expect(out.startsWith(HEAD)).toBe(true);
    expect(out).toContain(markdownPage(md));
    const d = parse(out);
    expect(d.querySelector('pre')?.textContent).toBe(md);
    expect(d.querySelectorAll('script').length).toBe(1); // only the tripwire
    expect(d.querySelector('img')).toBeNull();
  });

  it('escapes all five HTML specials', () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe('&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  });

  it('puts the token in the tripwire, and refuses a token that could break out of it', () => {
    expect(sealPage('<p>x', 'html', { token: 'abc123' })).toContain('parent.postMessage("abc123"');
    const bad = sealGuard('x");alert(1);("');
    expect(bad).toContain('parent.postMessage("sealed"');
    expect(bad).not.toContain('alert');
    const tok = newSealToken();
    expect(tok).toMatch(/^[0-9a-f]{32}$/);
    expect(newSealToken()).not.toBe(tok);
  });

  it("the tripwire takes the functions it uses before the page runs, and listens in the capture phase", () => {
    const g = sealGuard('t');
    expect(g).toContain('send=c.bind(MessagePort.prototype.postMessage)');
    expect(g).toContain('on=c.bind(EventTarget.prototype.addEventListener)');
    expect(g).toContain('stop=c.bind(Event.prototype.stopImmediatePropagation),cancel=c.bind(Event.prototype.preventDefault)');
    expect(g).toContain(`on(w,'load',function(){send(port,"loaded")},true)`);
    // Real presses only (isTrusted), so the window can tell a click into the frame from a page taking focus.
    expect(g).toContain(`on(w,'pointerdown',function(e){if(e.isTrusted)send(port,"down")},true)`);
  });

  it('the tripwire stops and cancels copy, cut and dragstart before the page sees them', () => {
    const g = sealGuard('t');
    expect(g).toContain("function keep(e){stop(e);cancel(e)}on(w,'copy',keep,true);on(w,'cut',keep,true);on(w,'dragstart',keep,true);");
  });

  it('the tripwire watches for frames (document and every shadow root, made open) and for document.open', () => {
    const g = sealGuard('t');
    expect(g).toContain("FR='iframe,frame,fencedframe,object,embed'");
    expect(g).toContain('observe(mo,d,OPT)');
    expect(g).toContain("o.mode='open'");
    expect(g).toContain('send(port,"frame")');
    expect(g).toContain('send(port,"reset")');
    for (const k of ["guard(Document.prototype,'write',true)", "guard(Document.prototype,'writeln',true)", "guard(EP,'setHTMLUnsafe')", "guard(ShadowRoot.prototype,'setHTMLUnsafe')", "guard(Document,'parseHTMLUnsafe')"]) expect(g).toContain(k);
  });

  it('the tripwire is valid script', () => {
    const g = sealGuard('t');
    const body = g.slice('<script>'.length, -'</script>'.length);
    expect(() => new Function(body)).not.toThrow();
    expect(g.indexOf('</script')).toBe(g.length - '</script>'.length);
  });

  it('declarative shadow roots are off: shadowrootmode is renamed wherever it appears, in any case', () => {
    expect(noDeclarativeShadow('<div><template shadowrootmode="closed"><iframe></iframe></template></div>')).toBe('<div><template data-sealed-shadowrootmode="closed"><iframe></iframe></template></div>');
    expect(noDeclarativeShadow('<template SHADOWROOTMODE=open>')).toBe('<template data-sealed-shadowrootmode=open>');
    expect(sealPage('<template shadowRootMode="open"><p>x</p></template>', 'html')).toBe(HEAD + '<template data-sealed-shadowrootmode="open"><p>x</p></template>');
    const d = parse(sealPage('<div id="h"><template shadowrootmode="open"><p>in</p></template></div>', 'html'));
    expect((d.getElementById('h') as HTMLElement).shadowRoot).toBeNull();
  });

  it('the permissions policy turns features off, with no empty or allow-all entry', () => {
    const parts = SEAL_ALLOW.split('; ');
    expect(parts.length).toBeGreaterThan(40);
    for (const p of parts) expect(p).toMatch(/^[a-z-]+ 'none'$/);
    for (const f of ['camera', 'microphone', 'geolocation', 'fullscreen', 'clipboard-write', 'clipboard-read', 'payment', 'picture-in-picture', 'storage-access', 'browsing-topics', 'sync-xhr', 'display-capture', 'usb', 'serial', 'hid']) {
      expect(parts).toContain(`${f} 'none'`);
    }
  });
});
