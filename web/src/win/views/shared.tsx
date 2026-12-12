import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button, Spinner, Text, makeStyles, tokens } from '@fluentui/react-components';
import { Copy16Regular, Checkmark16Regular } from '@fluentui/react-icons';
import { useApp } from '../../store/app';
import type { SessionView, ProjectInfo } from '../../lib/types';
import SendToButton from '../parts/SendTo';
import { recordCopy, sourceOf } from '../../lib/clipboard';
import { launchFolderOf, projectOfCwd } from '../parts/folderBrowser';
import { useStyles } from './styles';
import { INLINE, mdBlocks, type MdBlock } from '../../help/format';

/* ---------------- project windows of a folder session ---------------- */

/** One fresh project list at a time, however many windows of a worksheet ask for it together. */
let projectsAsked: Promise<void> | null = null;
const askProjects = () => (projectsAsked ??= useApp.getState().loadProjects().finally(() => { projectsAsked = null; }));

/**
 * The project a session's project windows work on (Files, Notepad, Style guide, Rules & memory, Design board, Future
 * ideas, token totals), or null when its folder isn't in a project: a folder session. Those windows then
 * stay closed; they never fall back to another project or treat the folder itself as one. A folder missing from the
 * list at hand is checked against a fresh list once (it may not have arrived yet after a reload, or the project was
 * made a moment ago): `known` is false until then.
 * A session on another box (`host`) has no project here at all: its path names a folder on the box, and this server's
 * project at the same path is a different one.
 */
export function useSessionProject(cwd: string, host?: string): { project: ProjectInfo | null; known: boolean } {
  const projects = useApp((a) => a.projects);
  const project = useMemo(() => (host ? null : projectOfCwd(projects, cwd)), [projects, cwd, host]);
  const [checked, setChecked] = useState<string | null>(null);
  useEffect(() => {
    if (host || project || checked === cwd) return;
    let live = true;
    void askProjects().finally(() => { if (live) setChecked(cwd); });
    return () => { live = false; };
  }, [project, checked, cwd, host]);
  return { project, known: !!host || !!project || checked === cwd };
}

/**
 * What a window that can't work for a session on another box yet shows instead of its content: never this server's files or pages for a box's path.
 */
export function NotOnBox({ text }: { text: string }) {
  const s = useStyles();
  return <div className={s.pad} data-testid="not-on-box"><Text>{text}</Text></div>;
}

/** What a project window shows on a folder session: its folder isn't a project, so this window has nothing to open. */
export function NotAProject({ what, cwd }: { what: string; cwd: string }) {
  const s = useStyles();
  return (
    <div className={s.pad} data-testid="not-a-project">
      <Text weight="semibold">This folder isn't a project</Text>
      <Text>{what} works in project folders. This session's folder, <span style={{ fontFamily: tokens.fontFamilyMonospace, overflowWrap: 'anywhere' }}>{cwd}</span>, isn't in one, so nothing of it is shown or saved here.</Text>
      <Text className={s.muted}>Claude still works in it as usual: the Conversation, Terminal, To-do, Activity and Browser windows all work.</Text>
    </div>
  );
}

/** Copy text to the clipboard (the async API, or the old way when the browser refuses it). */
async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

/** One-click copy: "Copy" → "Copied". */
export function CopyButton({ text, label = 'Copy', title, style }: { text: string; label?: string; title?: string; style?: React.CSSProperties }) {
  const [state, setState] = useState<'idle' | 'ok' | 'err'>('idle');
  return (
    <Button size="small" appearance="subtle" title={title ?? 'Copy to the clipboard'} data-testid="copy-button"
      icon={state === 'ok' ? <Checkmark16Regular style={{ color: '#16a34a' }} /> : <Copy16Regular />}
      style={{ minWidth: 0, ...style }}
      onClick={(e) => { e.stopPropagation(); recordCopy(text, sourceOf(e.currentTarget)); void copyText(text).then((ok) => { setState(ok ? 'ok' : 'err'); setTimeout(() => setState('idle'), 1800); }); }}>
      {state === 'ok' ? 'Copied' : state === 'err' ? "Couldn't copy" : label}
    </Button>
  );
}

const CORNER_BUTTON: React.CSSProperties = { background: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke2}` };

/**
 * One code block with its own Copy button (commands, prompts to hand to another session…). In the Conversation window
 * (sendFrom: the session it is in) it also gets "Send to": the block goes into another session's message box, unsent.
 */
function CodeBlock({ code, sendFrom }: { code: string; sendFrom?: SessionView }) {
  const s = useStyles();
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), note.ok ? 8_000 : 15_000);
    return () => clearTimeout(t);
  }, [note]);
  return <div style={{ position: 'relative' }}>
    <div style={{ position: 'absolute', top: 4, right: 4, display: 'flex', gap: 4 }}>
      {sendFrom && <SendToButton from={sendFrom} text={code} onNote={setNote} style={CORNER_BUTTON} />}
      <CopyButton text={code} title="Copy this block" style={CORNER_BUTTON} />
    </div>
    <pre className={s.code} style={{ paddingRight: sendFrom ? 180 : 90 }}>{code}</pre>
    {note && <Text size={200} role="status" data-testid="send-to-note" style={{ display: 'block', marginBottom: 6, color: note.ok ? tokens.colorPaletteGreenForeground1 : tokens.colorPaletteRedForeground1 }}>{note.text}</Text>}
  </div>;
}

const useMd = makeStyles({
  p: { margin: '0 0 6px', whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.5, '&:last-child': { marginBottom: 0 } },
  h: { overflowWrap: 'anywhere', fontWeight: 700, lineHeight: 1.3, margin: '8px 0 4px' },
  list: { margin: '2px 0 6px', paddingLeft: '22px', '& li': { margin: '2px 0', whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.5 }, '& li > ul, & li > ol': { margin: '2px 0' } },
  quote: { margin: '4px 0 6px', padding: '2px 10px', borderLeft: `3px solid ${tokens.colorBrandStroke1}`, color: tokens.colorNeutralForeground2 },
  code: { fontFamily: tokens.fontFamilyMonospace, fontSize: '0.9em', background: tokens.colorNeutralBackground1, border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: '4px', padding: '0 4px' },
  link: { color: tokens.colorBrandForegroundLink, textDecoration: 'underline' },
  scroll: { overflowX: 'auto', maxWidth: '100%', margin: '4px 0 8px' },
  table: { borderCollapse: 'collapse', '& th, & td': { border: `1px solid ${tokens.colorNeutralStroke2}`, padding: '4px 8px', verticalAlign: 'top', textAlign: 'left', whiteSpace: 'normal', lineHeight: 1.4 }, '& th': { background: tokens.colorNeutralBackground4, fontWeight: 600 } },
});
type MdStyles = ReturnType<typeof useMd>;

/** Only web addresses become links; anything else (a path, javascript:, help) stays its words. */
const webUrl = (href: string): string | null => { try { const u = new URL(href); return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null; } catch { return null; } };

/** Inline Markdown as React nodes (never HTML): bold, italics, code, web links; a picture shows its words. */
function MdInline({ text, s, noLinks }: { text: string; s: MdStyles; noLinks?: boolean }): ReactNode {
  const out: ReactNode[] = [];
  let last = 0, k = 0;
  const re = new RegExp(INLINE.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] !== undefined) out.push(m[1]);
    else if (m[2] !== undefined) out.push(<code key={k++} className={s.code}>{m[3]}</code>);
    else if (m[4] !== undefined) out.push(m[4]);
    else if (m[6] !== undefined) {
      const url = noLinks ? null : webUrl(m[7]);
      out.push(url
        ? <a key={k++} className={s.link} href={url} title={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"><MdInline text={m[6]} s={s} noLinks /></a>
        : <MdInline key={k++} text={m[6]} s={s} noLinks />);
    } else if (m[8] !== undefined) out.push(<b key={k++}><MdInline text={m[8]} s={s} noLinks={noLinks} /></b>);
    else if (m[9] !== undefined) out.push(<i key={k++}><MdInline text={m[9]} s={s} noLinks={noLinks} /></i>);
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

const HEADING_PX = [18, 16, 15, 14, 14, 14];

function MdBlocksView({ blocks, s, sendFrom }: { blocks: MdBlock[]; s: MdStyles; sendFrom?: SessionView }) {
  return <>{blocks.map((b, i) => {
    switch (b.t) {
      case 'h': return <div key={i} role="heading" aria-level={b.level} className={s.h} style={{ fontSize: HEADING_PX[b.level - 1] }}><MdInline text={b.text} s={s} /></div>;
      case 'p': return <div key={i} className={s.p}><MdInline text={b.text} s={s} /></div>;
      case 'code': return <CodeBlock key={i} code={b.text} sendFrom={sendFrom} />;
      case 'quote': return <blockquote key={i} className={s.quote}><MdBlocksView blocks={b.blocks} s={s} sendFrom={sendFrom} /></blockquote>;
      case 'hr': return <hr key={i} style={{ border: 'none', borderTop: `1px solid ${tokens.colorNeutralStroke2}`, margin: '8px 0' }} />;
      case 'list': {
        const items = b.items.map((it, j) => (
          <li key={j}>
            {it.check !== null && <span aria-hidden>{it.check ? '\u2611 ' : '\u2610 '}</span>}
            <MdInline text={it.text} s={s} />
            {it.children.length > 0 && <MdBlocksView blocks={it.children} s={s} sendFrom={sendFrom} />}
          </li>
        ));
        return b.ordered ? <ol key={i} className={s.list} start={b.start}>{items}</ol> : <ul key={i} className={s.list}>{items}</ul>;
      }
      case 'table': return (
        <div key={i} className={s.scroll} data-testid="rich-table">
          <table className={s.table}>
            <thead><tr>{b.head.map((c, j) => <th key={j} style={{ textAlign: b.align[j] ?? 'left' }}><MdInline text={c} s={s} /></th>)}</tr></thead>
            <tbody>{b.rows.map((r, j) => <tr key={j}>{b.head.map((_, c) => <td key={c} style={{ textAlign: b.align[c] ?? 'left' }}><MdInline text={r[c] ?? ''} s={s} /></td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    }
  })}</>;
}

/**
 * Claude's words as formatted Markdown: tables, lists, headings, bold, italics, code and web links, and code blocks with
 * Copy and Send. Built as React nodes, so nothing in the text can inject HTML. A paragraph keeps Claude's own line breaks.
 */
export const RichText = memo(function RichText({ text, sendFrom }: { text: string; sendFrom?: SessionView }) {
  const s = useMd();
  const blocks = useMemo(() => mdBlocks(text, 1, '\n'), [text]);
  return <MdBlocksView blocks={blocks} s={s} sendFrom={sendFrom} />;
});

/** What a window shows while its project, or its page's code, is still being found. */
export function Fallback() {
  return <div style={{ padding: 16 }}><Spinner size="tiny" /></div>;
}

/**
 * A window that works on a session's project: it draws `children` with the project's folder, or says so (NotAProject) on a
 * folder session (never another project), or waits (Fallback) until the project list is known. `launched`: the project the
 * session was started in, not where Claude has cd'd to since (Waiting On You, Dev Console, Mods, Artifacts, Code, Flowchart).
 */
export function InProject({ session, what, launched, children }: { session: SessionView; what: string; launched?: boolean; children: (projectPath: string) => ReactNode }) {
  const folder = launched ? launchFolderOf(session) : session.cwd;
  const { project, known } = useSessionProject(folder, session.host);
  if (project) return <>{children(project.path)}</>;
  return known ? <NotAProject what={what} cwd={folder} /> : <Fallback />;
}
