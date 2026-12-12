import type { ReactNode } from 'react';
import { makeStyles, tokens } from '@fluentui/react-components';
import { INLINE, helpHref, mdBlocks, parseHref, placeOf, slug, type HelpAction, type HelpPlace, type MdBlock } from './format';

/**
 * Help's Markdown, shown as text only (like the Interview window's SpecDoc): headings, paragraphs, lists (nested and
 * numbered), bold, italics, code, quotes, tables, links and pictures. Never raw HTML: every piece of text is a React text
 * node, so `<img onerror=…>` in a topic shows as those characters. Links: help:<id>, help:glossary#<term> and
 * help:index move inside Help (onGo; their address, /#help/…, opens Help there in a new tab); https:// addresses open in
 * a new tab; anything else is plain text. Pictures: only shot:<file> (a screenshot this build ships, see `shots`);
 * anything else shows its words instead. The blocks and the inline pattern come from format.ts, where the help check
 * reads the same ones.
 */

export interface MdContext {
  onGo(place: HelpPlace): void;
  /** Screenshot file name → its address in this build. */
  shots: Readonly<Record<string, string>>;
  /** Do an `action:<name>` link (a button, e.g. Take the tour). Without it such a link is plain text. */
  onAction?(name: HelpAction): void;
  /** Open a picture full size. */
  onPicture?(src: string, alt: string): void;
  /** Put in front of every heading's anchor to make its element id. */
  idPrefix: string;
}

const useStyles = makeStyles({
  // A heading a link scrolls to lands a little below the top; under the Glossary's and Index's letters, which stick to
  // the top, when they are there (Help.tsx sets the scroller's scroll padding to their height).
  doc: { lineHeight: 1.6, fontSize: tokens.fontSizeBase400, color: tokens.colorNeutralForeground1, '& p': { margin: '8px 0' }, '& h1, & h2, & h3, & h4': { scrollMarginTop: '8px' } },
  h1: { fontSize: '28px', lineHeight: 1.25, fontWeight: 700, margin: '4px 0 12px' },
  h2: { fontSize: '21px', lineHeight: 1.3, fontWeight: 700, margin: '26px 0 8px', paddingBottom: '4px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}` },
  h3: { fontSize: '17px', fontWeight: 700, margin: '18px 0 6px' },
  h4: { fontSize: '15px', fontWeight: 700, margin: '14px 0 4px' },
  list: { margin: '6px 0 10px', paddingLeft: '26px', '& li': { margin: '4px 0' }, '& li > ul, & li > ol': { margin: '4px 0' } },
  code: { fontFamily: tokens.fontFamilyMonospace, fontSize: '0.9em', background: tokens.colorNeutralBackground3, padding: '1px 5px', borderRadius: '4px' },
  pre: { fontFamily: tokens.fontFamilyMonospace, fontSize: '0.9em', background: tokens.colorNeutralBackground3, padding: '10px 12px', borderRadius: '6px', overflowX: 'auto', whiteSpace: 'pre', margin: '8px 0' },
  quote: { margin: '10px 0', padding: '6px 14px', borderLeft: `4px solid ${tokens.colorBrandStroke1}`, background: tokens.colorNeutralBackground2, borderRadius: '0 6px 6px 0' },
  table: { borderCollapse: 'collapse', margin: '10px 0', width: '100%', '& th, & td': { border: `1px solid ${tokens.colorNeutralStroke2}`, padding: '6px 10px', verticalAlign: 'top', textAlign: 'left' }, '& th': { background: tokens.colorNeutralBackground3, fontWeight: 600 } },
  link: { color: tokens.colorBrandForegroundLink, textDecoration: 'underline', cursor: 'pointer', ':hover': { color: tokens.colorBrandForegroundLinkHover } },
  dead: { textDecoration: 'underline dotted', cursor: 'help' },
  shotBtn: { display: 'block', padding: 0, margin: '10px 0', border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: '8px', overflow: 'hidden', background: tokens.colorNeutralBackground2, cursor: 'zoom-in', maxWidth: '100%' },
  shot: { display: 'block', maxWidth: '100%', height: 'auto' },
  caption: { display: 'block', fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, margin: '-4px 0 10px' },
  noShot: { display: 'inline-block', padding: '2px 8px', borderRadius: '4px', border: `1px dashed ${tokens.colorNeutralStroke1}`, color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200 },
});
type Styles = ReturnType<typeof useStyles>;

/* ---------------------------------------------------------------- inline */

function Inline({ text, ctx, s, noLinks }: { text: string; ctx: MdContext; s: Styles; noLinks?: boolean }): ReactNode {
  const out: ReactNode[] = [];
  let last = 0, k = 0;
  const re = new RegExp(INLINE.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) out.push(m[1]);
    else if (m[2] !== undefined) out.push(<code key={k++} className={s.code}>{m[3]}</code>);
    else if (m[4] !== undefined) out.push(<Picture key={k++} alt={m[4]} href={m[5]} ctx={ctx} s={s} />);
    else if (m[6] !== undefined) {
      if (noLinks) out.push(<Inline key={k++} text={m[6]} ctx={ctx} s={s} noLinks />);
      else out.push(<Link key={k++} label={m[6]} href={m[7]} ctx={ctx} s={s} />);
    } else if (m[8] !== undefined) out.push(<b key={k++}><Inline text={m[8]} ctx={ctx} s={s} noLinks={noLinks} /></b>);
    else if (m[9] !== undefined) out.push(<i key={k++}><Inline text={m[9]} ctx={ctx} s={s} noLinks={noLinks} /></i>);
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

/** Text a screen reader hears and the eye does not (an outside link opens a new tab). */
const SR_ONLY = { position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 } as const;

function Link({ label, href, ctx, s }: { label: string; href: string; ctx: MdContext; s: Styles }) {
  const t = parseHref(href);
  const place = placeOf(t);
  const text = <Inline text={label} ctx={ctx} s={s} noLinks />;
  if (place) {
    return <a className={s.link} href={helpHref(place)} data-help-link={href} onClick={(e) => { e.preventDefault(); ctx.onGo(place); }}>{text}</a>;
  }
  if (t.kind === 'action' && ctx.onAction) return <button type="button" className={s.link} style={{ background: 'none', border: 'none', padding: 0, font: 'inherit' }} onClick={() => ctx.onAction?.(t.name)}>{text}</button>;
  if (t.kind === 'external') return <a className={s.link} href={t.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{text}{' '}<span aria-hidden="true">↗</span><span style={SR_ONLY}>(opens in a new tab)</span></a>;
  if (t.kind === 'shot' && ctx.shots[t.name]) {
    const src = ctx.shots[t.name];
    return <a className={s.link} href={src} onClick={(e) => { if (ctx.onPicture) { e.preventDefault(); ctx.onPicture(src, label); } }}>{text}</a>;
  }
  return <span className={s.dead} title="This link doesn't lead anywhere in Help">{text}</span>;
}

function Picture({ alt, href, ctx, s }: { alt: string; href: string; ctx: MdContext; s: Styles }) {
  const t = parseHref(href);
  const src = t.kind === 'shot' ? ctx.shots[t.name] : undefined;
  if (!src) return <span className={s.noShot} role="img" aria-label={alt || 'picture'}>Picture: {alt || (t.kind === 'shot' ? t.name : href)}</span>;
  return (
    <button type="button" className={s.shotBtn} onClick={() => ctx.onPicture?.(src, alt)} title="Show full size" aria-label={alt ? `${alt} (show full size)` : 'Show the picture full size'}>
      <img className={s.shot} src={src} alt={alt} loading="lazy" />
    </button>
  );
}

/* ---------------------------------------------------------------- render */

function Blocks({ blocks, ctx, s }: { blocks: MdBlock[]; ctx: MdContext; s: Styles }) {
  return <>{blocks.map((b, i) => <BlockView key={i} b={b} ctx={ctx} s={s} />)}</>;
}

function BlockView({ b, ctx, s }: { b: MdBlock; ctx: MdContext; s: Styles }) {
  switch (b.t) {
    case 'h': {
      const Tag = (['h1', 'h2', 'h3', 'h4', 'h4', 'h4'] as const)[b.level - 1];
      const cls = [s.h1, s.h2, s.h3, s.h4, s.h4, s.h4][b.level - 1];
      return <Tag id={`${ctx.idPrefix}${slug(b.text)}`} className={cls} data-anchor={slug(b.text)}><Inline text={b.text} ctx={ctx} s={s} /></Tag>;
    }
    case 'p': {
      // A paragraph that is only a picture gets its words as a caption under it.
      const only = /^!\[([^\]]*)\]\(\s*(?:[^()\s]|\([^()\s]*\))+(?:\s+"[^"]*")?\s*\)$/.exec(b.text.trim());
      if (only) return <><Inline text={b.text} ctx={ctx} s={s} />{only[1] && <span className={s.caption}>{only[1]}</span>}</>;
      return <p><Inline text={b.text} ctx={ctx} s={s} /></p>;
    }
    case 'list': {
      const items = b.items.map((it, i) => (
        <li key={i}>
          {it.check !== null && <span aria-hidden>{it.check ? '☑ ' : '☐ '}</span>}
          <Inline text={it.text} ctx={ctx} s={s} />
          {it.children.length > 0 && <Blocks blocks={it.children} ctx={ctx} s={s} />}
        </li>
      ));
      return b.ordered ? <ol className={s.list} start={b.start}>{items}</ol> : <ul className={s.list}>{items}</ul>;
    }
    case 'code': return <pre className={s.pre}>{b.text}</pre>;
    case 'quote': return <blockquote className={s.quote}><Blocks blocks={b.blocks} ctx={ctx} s={s} /></blockquote>;
    case 'table': return (
      <table className={s.table}>
        <thead><tr>{b.head.map((c, i) => <th key={i}><Inline text={c} ctx={ctx} s={s} /></th>)}</tr></thead>
        <tbody>{b.rows.map((r, i) => <tr key={i}>{b.head.map((_, j) => <td key={j}><Inline text={r[j] ?? ''} ctx={ctx} s={s} /></td>)}</tr>)}</tbody>
      </table>
    );
    case 'hr': return <hr style={{ border: 'none', borderTop: `1px solid ${tokens.colorNeutralStroke2}`, margin: '16px 0' }} />;
  }
}

/** Show some of Help's Markdown. */
export default function HelpMarkdown({ text, ctx, testId }: { text: string; ctx: MdContext; testId?: string }) {
  const s = useStyles();
  const blocks = mdBlocks(text);
  return <div className={s.doc} data-testid={testId}><Blocks blocks={blocks} ctx={ctx} s={s} /></div>;
}
