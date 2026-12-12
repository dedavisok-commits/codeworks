import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Button, Dialog, DialogBody, DialogContent, DialogSurface, DialogTitle, SearchBox, Text, makeStyles, mergeClasses, tokens, useFocusFinders, useModalAttributes,
} from '@fluentui/react-components';
import { ArrowLeft20Regular, ArrowReply20Regular, BookLetter20Regular, Dismiss20Regular, Rocket20Regular, TextBulletListLtr20Regular } from '@fluentui/react-icons';
import { content as bundled } from '../../help/content';
import { GROUPS } from '../../help/manifest';
import { headings, helpHref, searchHelp, shotsIn, type HelpContent, type HelpPlace, type HelpTopic, type SearchHit } from '../../help/format';
import HelpMarkdown, { type MdContext } from '../../help/Markdown';
import PlugsIn from '../../help/PlugsIn';
import { lastHelpTopic, rememberHelpTopic, useHelpOverlay } from '../../help/open';
import { go, useNav } from '../nav';
import { SCREEN } from '../screens/protocol';
import { useTour } from '../parts/tour';

/**
 * Help: a full help menu with the whole glossary, an index and a walkthrough for each
 * window and feature. Left: a search box and the contents (Start here, Windows, Features; Glossary and
 * Index). Right: the topic chosen, from web/src/help/topics/<id>.md. In the main window it is the Help page of the top
 * menu bar; on Screen 2 or 3 it opens over the screen (HelpOverlay). A window's menu › Help for this window opens it at
 * the topic named after that window's kind.
 */

const PREFIX = 'help-a-';
const letterAnchor = (letter: string) => `letter-${letter === '#' ? 'other' : letter.toLowerCase()}`;
/** Keep `px` at the top of a scroller clear when it scrolls something into view (the letters' height; 0: nothing). */
const padTop = (el: HTMLElement | null, px: number) => { if (el) el.style.scrollPaddingTop = px ? `${px}px` : ''; };

const useStyles = makeStyles({
  root: { display: 'grid', gridTemplateColumns: 'minmax(250px, 330px) minmax(0, 1fr)', height: '100%', minHeight: 0, background: tokens.colorNeutralBackground2 },
  side: { display: 'grid', gridTemplateRows: 'auto auto minmax(0, 1fr)', gap: '10px', padding: '14px 10px 10px 14px', minHeight: 0, borderRight: `1px solid ${tokens.colorNeutralStroke2}` },
  refs: { display: 'flex', flexWrap: 'wrap', gap: '6px' },
  list: { overflowY: 'auto', minHeight: 0, paddingRight: '4px', display: 'grid', alignContent: 'start', gap: '1px' },
  groupHead: { fontSize: tokens.fontSizeBase200, fontWeight: tokens.fontWeightSemibold, textTransform: 'uppercase', letterSpacing: '.06em', color: tokens.colorNeutralForeground3, padding: '12px 10px 4px' },
  nav: {
    display: 'block', width: '100%', textAlign: 'left', border: 'none', background: 'transparent', padding: '6px 10px', borderRadius: '6px', cursor: 'pointer',
    fontFamily: 'inherit', fontSize: tokens.fontSizeBase300, color: tokens.colorNeutralForeground1, ':hover': { background: tokens.colorSubtleBackgroundHover },
  },
  navOn: { background: tokens.colorBrandBackground2, color: tokens.colorBrandForeground2, fontWeight: tokens.fontWeightSemibold, ':hover': { background: tokens.colorBrandBackground2Hover } },
  hits: { listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '2px' },
  hit: { display: 'grid', gap: '2px', width: '100%', textAlign: 'left', border: 'none', background: 'transparent', padding: '8px 10px', borderRadius: '6px', cursor: 'pointer', fontFamily: 'inherit', color: tokens.colorNeutralForeground1, ':hover': { background: tokens.colorSubtleBackgroundHover } },
  hitTitle: { fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase300 },
  hitTag: { fontSize: tokens.fontSizeBase100, fontWeight: tokens.fontWeightRegular, color: tokens.colorNeutralForeground3, marginLeft: '6px' },
  snip: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, lineHeight: 1.4 },
  main: { display: 'grid', gridTemplateRows: 'auto minmax(0, 1fr)', minHeight: 0, background: tokens.colorNeutralBackground1 },
  bar: { display: 'flex', alignItems: 'center', gap: '4px', padding: '6px 12px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, minHeight: '40px' },
  scroll: { overflowY: 'auto', minHeight: 0 },
  article: { maxWidth: '980px', margin: '0 auto', padding: '18px 32px 60px' },
  eyebrow: { fontSize: tokens.fontSizeBase200, fontWeight: tokens.fontWeightSemibold, textTransform: 'uppercase', letterSpacing: '.06em', color: tokens.colorBrandForeground1 },
  h1: { fontSize: '28px', lineHeight: 1.25, fontWeight: 700, margin: '4px 0 12px' },
  lead: { color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase400, margin: '0 0 10px' },
  letters: { display: 'flex', flexWrap: 'wrap', gap: '4px', margin: '6px 0 14px', position: 'sticky', top: 0, background: tokens.colorNeutralBackground1, padding: '6px 0', zIndex: 1 },
  letter: { minWidth: '30px', padding: '2px 6px', border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: '4px', background: 'transparent', cursor: 'pointer', fontFamily: 'inherit', fontWeight: 600, color: tokens.colorNeutralForeground1, ':hover': { background: tokens.colorSubtleBackgroundHover }, ':disabled': { cursor: 'default', opacity: 0.35 } },
  letterHead: { fontSize: '22px', fontWeight: 700, margin: '18px 0 6px', paddingBottom: '4px', borderBottom: `1px solid ${tokens.colorNeutralStroke2}`, scrollMarginTop: '8px' },
  index: { listStyle: 'none', margin: 0, padding: 0, columns: '2 300px', columnGap: '32px', '& li': { breakInside: 'avoid', padding: '3px 0', lineHeight: 1.45 } },
  indexLabel: { fontWeight: tokens.fontWeightSemibold },
  link: { color: tokens.colorBrandForegroundLink, textDecoration: 'underline', cursor: 'pointer', ':hover': { color: tokens.colorBrandForegroundLinkHover } },
  pics: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '12px', marginTop: '8px' },
  pic: { display: 'grid', gap: '4px', padding: 0, border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: '8px', overflow: 'hidden', background: tokens.colorNeutralBackground2, cursor: 'zoom-in', fontFamily: 'inherit', color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, textAlign: 'left' },
  picImg: { display: 'block', width: '100%', height: '160px', objectFit: 'cover', objectPosition: 'top left' },
  picName: { padding: '0 8px 6px' },
  // Under a screen's own notices (main gone, a second copy: zIndex 100), over its windows.
  cover: { position: 'absolute', inset: 0, zIndex: 80, display: 'grid', padding: '18px', background: 'rgba(15,23,42,.55)' },
  coverCard: { minHeight: 0, borderRadius: '10px', overflow: 'hidden', boxShadow: tokens.shadow28, background: tokens.colorNeutralBackground1, ':focus': { outlineStyle: 'none' } },
});

export interface HelpViewProps {
  content: HelpContent;
  place: HelpPlace;
  onGo(place: HelpPlace): void;
  /** The way back to where Help was opened from (Help for this window: the worksheet). */
  back?: { label: string; onClick(): void };
  /** Help shown over a screen: its close button. */
  onClose?(): void;
}

/** Help itself: what it shows is `place`, and every move inside it goes through onGo. */
export function HelpView({ content, place, onGo, back, onClose }: HelpViewProps) {
  const s = useStyles();
  const [query, setQuery] = useState('');
  const [history, setHistory] = useState<HelpPlace[]>([]);
  const [picture, setPicture] = useState<{ src: string; alt: string } | null>(null);
  // Counts every move (goTo), so a move to the place already shown (a letter clicked again, the open topic) scrolls too.
  const [jump, setJump] = useState(0);
  const scroller = useRef<HTMLDivElement | null>(null);
  const hits = useMemo(() => searchHelp(query, content.topics, content.glossary?.terms ?? []), [query, content]);
  const topic = content.byId.get(place.topic);
  const known = !!topic || place.topic === 'glossary' || place.topic === 'index';

  // Back goes to the place shown before, however Help got away from it: a link, the contents, search, or from outside
  // (the menu bar's Start here, Glossary and Index; Help for this window). Only Back itself adds nothing.
  const shown = useRef<HelpPlace>(place);
  const goingBack = useRef(false);
  useEffect(() => {
    const was = shown.current;
    shown.current = { topic: place.topic, ...(place.anchor ? { anchor: place.anchor } : {}) };
    if (was.topic === place.topic && was.anchor === place.anchor) return;
    if (goingBack.current) { goingBack.current = false; return; }
    setHistory((h) => [...h.slice(-49), was]);
  }, [place.topic, place.anchor]);

  const goTo = (p: HelpPlace) => { setJump((n) => n + 1); onGo(p); };
  const goBack = () => {
    const prev = history[history.length - 1];
    if (!prev) return;
    setHistory((h) => h.slice(0, -1));
    goingBack.current = prev.topic !== place.topic || prev.anchor !== place.anchor;
    onGo(prev);
  };
  const openHit = (h: SearchHit) => goTo(h.kind === 'topic' ? { topic: h.id } : { topic: 'glossary', anchor: h.id });
  // The Glossary's and Index's letters stick to the top of the scroller: a jump lands under them (its scroll padding).
  // They tell their height before the scroller is attached when Help opens on them, so it is kept for then too.
  const bar = useRef(0);
  const scrollerRef = useCallback((el: HTMLDivElement | null) => { scroller.current = el; padTop(el, bar.current); }, []);
  const onLetters = useCallback((px: number) => { bar.current = px; padTop(scroller.current, px); }, []);

  useEffect(() => { if (known) rememberHelpTopic(place.topic); }, [place.topic, known]);
  // A link to a heading or term: scroll it into view and flash it; anything else starts at the top.
  useEffect(() => {
    const el = place.anchor ? document.getElementById(PREFIX + place.anchor) : null;
    if (!el) { scroller.current?.scrollTo?.({ top: 0 }); return; }
    el.scrollIntoView?.({ block: 'start' });
    el.classList.remove('cw-help-target');
    void el.offsetWidth; // so the flash plays again for a second jump to the same place
    el.classList.add('cw-help-target');
    const t = setTimeout(() => el.classList.remove('cw-help-target'), 2200);
    return () => { clearTimeout(t); el.classList.remove('cw-help-target'); };
  }, [place.topic, place.anchor, jump]);

  const ctx: MdContext = { onGo: goTo, shots: content.shots, onPicture: (src, alt) => setPicture({ src, alt }), idPrefix: PREFIX, ...(SCREEN === 1 ? { onAction: () => useTour.getState().replay() } : {}) };
  const nav = (key: string, label: string, on: boolean, onClick: () => void) => (
    <button key={key} type="button" className={mergeClasses(s.nav, on && s.navOn)} aria-current={on ? 'page' : undefined} onClick={onClick} data-testid="help-nav">{label}</button>
  );
  const q = query.trim();
  // New search words show their best match first: the list starts at the top, not where the contents were scrolled to.
  const list = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = 0; }, [q]);

  return (
    <div className={s.root} data-testid="help">
      <nav className={s.side} aria-label="Help contents">
        <SearchBox placeholder="Search help" aria-label="Search help" value={query} onChange={(_, d) => setQuery(d.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && hits[0]) openHit(hits[0]);
            if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery(''); }
          }} />
        <div className={s.refs}>
          <Button size="small" appearance={place.topic === 'glossary' ? 'primary' : 'secondary'} icon={<BookLetter20Regular />} onClick={() => goTo({ topic: 'glossary' })}>Glossary</Button>
          <Button size="small" appearance={place.topic === 'index' ? 'primary' : 'secondary'} icon={<TextBulletListLtr20Regular />} onClick={() => goTo({ topic: 'index' })}>Index</Button>
          {SCREEN === 1 && <Button size="small" appearance="secondary" icon={<Rocket20Regular />} onClick={() => useTour.getState().replay()}>Take the tour</Button>}
        </div>
        <div className={s.list} ref={list} data-testid="help-list">
          {q ? (
            <div data-testid="help-results">
              <Text size={200} block style={{ color: tokens.colorNeutralForeground3, padding: '0 10px 6px' }}>
                {!hits.length ? `Nothing found for “${q}”. Try other or fewer words.`
                  : hits[0].partial ? `Nothing has every word of “${q}”; these have some of them.`
                    : `${hits.length} result${hits.length === 1 ? '' : 's'} for “${q}”`}
              </Text>
              <ul className={s.hits} aria-label="Search results">
                {hits.map((h) => (
                  <li key={`${h.kind}:${h.id}`}>
                    <button type="button" className={mergeClasses(s.hit, (h.kind === 'topic' ? place.topic === h.id : place.topic === 'glossary' && place.anchor === h.id) && s.navOn)} onClick={() => openHit(h)} data-testid="help-hit">
                      <span className={s.hitTitle}>{h.title}<span className={s.hitTag}>{h.kind === 'glossary' ? 'Glossary' : groupLabel(content.byId.get(h.id))}</span></span>
                      <span className={s.snip}>{h.snippet}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div data-testid="help-contents">
              {content.groups.map((g) => (
                <div key={g.id} role="group" aria-label={g.label}>
                  <div className={s.groupHead}>{g.label}</div>
                  {g.topics.map((t) => nav(t.id, t.title, place.topic === t.id, () => goTo({ topic: t.id })))}
                </div>
              ))}
              {!content.topics.length && <Text size={300} block style={{ padding: '8px 10px', color: tokens.colorNeutralForeground3 }}>No help topics in this build yet.</Text>}
            </div>
          )}
        </div>
      </nav>
      <div className={s.main}>
        <div className={s.bar}>
          <Button appearance="subtle" icon={<ArrowLeft20Regular />} disabled={!history.length} onClick={goBack}>Back</Button>
          {back && <Button appearance="subtle" icon={<ArrowReply20Regular />} onClick={back.onClick}>{back.label}</Button>}
          <span style={{ flex: 1 }} />
          {onClose && <Button appearance="subtle" icon={<Dismiss20Regular />} onClick={onClose}>Close help</Button>}
        </div>
        <div className={s.scroll} ref={scrollerRef}>
          <article className={s.article} data-testid="help-article">
            {place.topic === 'glossary' ? <GlossaryPage content={content} ctx={ctx} s={s} goTo={goTo} onLetters={onLetters} />
              : place.topic === 'index' ? <IndexPage content={content} s={s} goTo={goTo} onLetters={onLetters} />
                : topic ? <TopicPage topic={topic} content={content} ctx={ctx} s={s} onPicture={(src, alt) => setPicture({ src, alt })} onGo={goTo} />
                  : <Missing id={place.topic} content={content} s={s} />}
          </article>
        </div>
      </div>
      <Dialog open={!!picture} onOpenChange={(_, d) => { if (!d.open) setPicture(null); }}>
        <DialogSurface style={{ maxWidth: 'calc(96vw / var(--cw-scale, 1))', width: 'fit-content' }}>
          <DialogBody>
            <DialogTitle action={<Button appearance="subtle" aria-label="Close" icon={<Dismiss20Regular />} onClick={() => setPicture(null)} />}>{picture?.alt || 'Picture'}</DialogTitle>
            <DialogContent>{picture && <img src={picture.src} alt={picture.alt} style={{ display: 'block', maxWidth: '100%', maxHeight: 'calc(78dvh / var(--cw-scale, 1))' }} />}</DialogContent>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}

type S = ReturnType<typeof useStyles>;
const groupLabel = (t: HelpTopic | undefined) => GROUPS.find((g) => g.id === t?.group)?.label ?? '';

function TopicPage({ topic, content, ctx, s, onPicture, onGo }: { topic: HelpTopic; content: HelpContent; ctx: MdContext; s: S; onPicture(src: string, alt: string): void; onGo(p: HelpPlace): void }) {
  const hasTitle = headings(topic.body).some((h) => h.level === 1);
  const inline = new Set(shotsIn(topic.body));
  const pictures = topic.screenshots.filter((n) => !inline.has(n) && content.shots[n]);
  // A feature's own topic is where "What plugs in here" links its features to.
  const topicOf = useMemo(() => new Map(content.topics.filter((t) => t.feature).map((t) => [t.feature!, t.id] as const)), [content]);
  return (
    <div data-testid="help-topic" data-topic={topic.id}>
      <div className={s.eyebrow}>{groupLabel(topic)}</div>
      {!hasTitle && <h1 className={s.h1}>{topic.title}</h1>}
      <HelpMarkdown text={topic.body} ctx={ctx} />
      {topic.slots.length > 0 && <PlugsIn slots={topic.slots} topicOf={topicOf} onGo={onGo} />}
      {pictures.length > 0 && (
        <section>
          <h2 className={s.letterHead}>Pictures</h2>
          <div className={s.pics}>
            {pictures.map((n) => (
              <button key={n} type="button" className={s.pic} onClick={() => onPicture(content.shots[n], n)} aria-label={`${n} (show full size)`}>
                <img className={s.picImg} src={content.shots[n]} alt={n} loading="lazy" />
                <span className={s.picName}>{n}</span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/** The letters A to Z, which stick to the top while the page scrolls; `onHeight` hears their height (they wrap when narrow). */
function Letters({ letters, all, onPick, onHeight, s }: { letters: string[]; all?: boolean; onPick(letter: string): void; onHeight(px: number): void; s: S }) {
  const show = all ? [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', ...(letters.includes('#') ? ['#'] : [])] : letters;
  const bar = useRef<HTMLDivElement>(null);
  // Measured before the page's jump runs (a layout effect), and again whenever the bar wraps to more or fewer rows.
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return undefined;
    const tell = () => onHeight(el.offsetHeight);
    tell();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(tell);
    ro?.observe(el);
    return () => { ro?.disconnect(); onHeight(0); };
  }, [onHeight]);
  return (
    <div ref={bar} className={s.letters} role="navigation" aria-label="Letters">
      {show.map((l) => <button key={l} type="button" className={s.letter} disabled={!letters.includes(l)} onClick={() => onPick(l)}>{l}</button>)}
    </div>
  );
}

function GlossaryPage({ content, ctx, s, goTo, onLetters }: { content: HelpContent; ctx: MdContext; s: S; goTo(p: HelpPlace): void; onLetters(px: number): void }) {
  const g = content.glossary;
  if (!g) return <div data-testid="help-glossary"><h1 className={s.h1}>Glossary</h1><p className={s.lead}>The glossary hasn't been added to this build yet.</p></div>;
  const first = new Map<string, string>();
  for (const t of g.terms) {
    const l = /^[a-z]/i.test(t.term) ? t.term[0].toUpperCase() : '#';
    if (!first.has(l)) first.set(l, t.anchor);
  }
  return (
    <div data-testid="help-glossary">
      <div className={s.eyebrow}>Reference</div>
      <h1 className={s.h1}>{g.title}</h1>
      {g.intro && <HelpMarkdown text={g.intro} ctx={ctx} />}
      <Letters letters={[...first.keys()]} all onPick={(l) => goTo({ topic: 'glossary', anchor: first.get(l)! })} onHeight={onLetters} s={s} />
      <HelpMarkdown text={g.terms.map((t) => `## ${t.term}\n\n${t.text}`).join('\n\n')} ctx={ctx} />
    </div>
  );
}

function IndexPage({ content, s, goTo, onLetters }: { content: HelpContent; s: S; goTo(p: HelpPlace): void; onLetters(px: number): void }) {
  return (
    <div data-testid="help-index">
      <div className={s.eyebrow}>Reference</div>
      <h1 className={s.h1}>Index</h1>
      <p className={s.lead}>Every topic's title and keywords, and every glossary term, A to Z. Each one leads to where it is explained.</p>
      <Letters letters={content.index.map((l) => l.letter)} all onPick={(l) => goTo({ topic: 'index', anchor: letterAnchor(l) })} onHeight={onLetters} s={s} />
      {content.index.map((l) => (
        <section key={l.letter}>
          <h2 id={PREFIX + letterAnchor(l.letter)} className={s.letterHead}>{l.letter}</h2>
          <ul className={s.index}>
            {l.entries.map((e) => (
              <li key={e.label} data-testid="help-index-entry">
                <span className={s.indexLabel}>{e.label}</span>{' — '}
                {e.targets.map((t, i) => (
                  <Fragment key={`${t.kind}:${t.id}`}>
                    {i > 0 && ' · '}
                    <a className={s.link} href={helpHref(t.kind === 'topic' ? { topic: t.id } : { topic: 'glossary', anchor: t.id })}
                      onClick={(ev) => { ev.preventDefault(); goTo(t.kind === 'topic' ? { topic: t.id } : { topic: 'glossary', anchor: t.id }); }}>{t.label}</a>
                  </Fragment>
                ))}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {!content.index.length && <p className={s.lead}>Nothing to list yet.</p>}
    </div>
  );
}

function Missing({ id, content, s }: { id: string; content: HelpContent; s: S }) {
  return (
    <div data-testid="help-missing">
      <h1 className={s.h1}>{content.topics.length ? 'No help for this yet' : 'Help topics are on their way'}</h1>
      <p className={s.lead}>
        {content.topics.length ? `There's no help topic called “${id}” in this build yet. Pick another one on the left, or search.`
          : 'This build has no help topics yet. They arrive with a later update.'}
      </p>
    </div>
  );
}

/** Where Help opens when nothing names a topic: the last one opened here, else Start here, else the first topic. */
export function defaultTopic(content: HelpContent): string {
  const last = lastHelpTopic();
  if (last && (content.byId.has(last) || last === 'glossary' || last === 'index')) return last;
  return content.byId.has('start') ? 'start' : content.topics[0]?.id ?? 'start';
}

/** The Help page of the main window's top menu bar: the place is in the page's route (go, nav.ts). */
export default function HelpPage({ content = bundled }: { content?: HelpContent }) {
  const params = useNav((n) => n.route.params) as { topic?: unknown; anchor?: unknown; from?: unknown } | undefined;
  const fromWindow = params?.from === 'sessions';
  const place: HelpPlace = typeof params?.topic === 'string' && params.topic
    ? { topic: params.topic, ...(typeof params.anchor === 'string' && params.anchor ? { anchor: params.anchor } : {}) }
    : { topic: defaultTopic(content) };
  return (
    <HelpView content={content} place={place}
      onGo={(p) => go({ page: 'help', params: { topic: p.topic, ...(p.anchor ? { anchor: p.anchor } : {}), ...(fromWindow ? { from: 'sessions' } : {}) } })}
      back={fromWindow ? { label: 'Back to your windows', onClick: () => go({ page: 'sessions' }) } : undefined} />
  );
}

/**
 * Help over Screen 2 or 3 (they have no menu bar): open while openHelp has set a place, closed with Close help or Esc.
 * A dialog: it takes the keyboard focus when it opens (away from the window menu it was opened from), keeps Tab inside
 * it, and gives the focus back to where it was when it closes.
 */
export function HelpOverlay({ content = bundled }: { content?: HelpContent }) {
  const s = useStyles();
  const place = useHelpOverlay((x) => x.place);
  const card = useRef<HTMLDivElement>(null);
  const { modalAttributes } = useModalAttributes({ trapFocus: true, legacyTrapFocus: true });
  const { findFirstFocusable } = useFocusFinders();
  const open = !!place;
  useEffect(() => {
    if (!open) return undefined;
    const before = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    // Into Help's first control (its search box), so Tab moves on inside it; the card itself when there is none.
    (card.current && findFirstFocusable(card.current) || card.current)?.focus();
    return () => { if (before?.isConnected) before.focus(); };
  }, [open, findFirstFocusable]);
  if (!place) return null;
  const close = () => useHelpOverlay.setState({ place: null });
  return (
    // Esc closes it, unless it was meant for the full-size picture (a dialog of its own, which closes first). A click on
    // the dimmed edge keeps the focus inside, so Esc still works after it.
    <div className={s.cover} data-testid="help-overlay"
      onMouseDown={(e) => { if (e.target === e.currentTarget) e.preventDefault(); }}
      onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented && !(e.target as Element).closest?.('.fui-DialogSurface')) close(); }}>
      <div ref={card} className={s.coverCard} role="dialog" aria-modal="true" aria-label="Help" tabIndex={-1} {...modalAttributes}>
        <HelpView content={content} place={place} onGo={(p) => useHelpOverlay.setState({ place: p })} onClose={close} />
      </div>
    </div>
  );
}
