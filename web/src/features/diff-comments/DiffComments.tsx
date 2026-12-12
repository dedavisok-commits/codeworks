import { useEffect, useMemo, useRef, useState } from 'react';
import type { editor as MonacoTypes, IDisposable } from 'monaco-editor';
import type { SlotProps } from '../types';
import CommentBar from './CommentBar';
import { diffHash, MAX_COMMENTS, MAX_TOTAL, MAX_LINE_TEXT, MAX_NOTE, newId, useComments, viewKey, type DiffComment, type Side } from './store';
import './diffComments.css';

// Monaco's MouseTargetType values for the gutter (the numbers only: this file must not load Monaco itself, since features
// load with the first page and Monaco loads with the Files window).
const GUTTER_GLYPH_MARGIN = 2;
const GUTTER_LINE_NUMBERS = 3;
const GUTTER_LINE_DECORATIONS = 4;
const GUTTER = new Set([GUTTER_GLYPH_MARGIN, GUTTER_LINE_NUMBERS, GUTTER_LINE_DECORATIONS]);

interface Draft { side: Side; line: number; lineText: string; lineTooLong: boolean }

const lineRange = (n: number) => ({ startLineNumber: n, startColumn: 1, endLineNumber: n, endColumn: 1 });
const sideWords = (s: Side) => (s === 'new' ? 'the new version (right)' : 'the old version (left)');

/** The line `n` of one side, as a draft (its text, or "too long" past what the server quotes). */
function draftFor(ed: MonacoTypes.ICodeEditor, side: Side, n: number): Draft | null {
  const model = ed.getModel();
  if (!model || n < 1 || n > model.getLineCount()) return null;
  const text = model.getLineContent(n);
  return text.length > MAX_LINE_TEXT ? { side, line: n, lineText: '', lineTooLong: true } : { side, line: n, lineText: text, lineTooLong: false };
}

/**
 * Line comments on an open diff (slot changes.diff): a "+" on the line number under the pointer, a click (or a tap) on a line
 * number opens a comment box for that line here above the diff, and lines with a comment are marked, the comment shown on
 * hover. The comment box sits above the diff rather than inside it (a Monaco view zone), so a window resize or a tablet's
 * keyboard can't lose it. Below it, the bar with all of the project's comments and Review and send.
 */
export default function DiffComments({ cwd, session, diff, editor }: SlotProps['changes.diff']) {
  const [list, setList] = useComments(cwd);
  const hash = useMemo(() => diffHash(diff.original, diff.modified), [diff.original, diff.modified]);
  const view = viewKey(diff);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [text, setText] = useState('');
  const [byNumber, setByNumber] = useState<{ side: Side; line: string }>({ side: 'new', line: '' });
  const [note, setNote] = useState('');
  const box = useRef<HTMLTextAreaElement | null>(null);

  // Comments written on another diff of this file are drawn as older (CommentBar) and mark no line (below): worked out
  // here, never stored, so looking at a diff writes nothing.
  const shown = useMemo(() => ({ path: diff.path, view, hash }), [diff.path, view, hash]);
  // Another file or diff: an unfinished comment box closes (its words stay until then).
  useEffect(() => { setDraft(null); setText(''); setNote(''); }, [diff.path, view, hash]);
  useEffect(() => { if (draft) box.current?.focus(); }, [draft]);

  // The "+" under the pointer and the click on a line number, on both sides.
  useEffect(() => {
    const sides: Array<[Side, MonacoTypes.ICodeEditor]> = [['old', editor.getOriginalEditor()], ['new', editor.getModifiedEditor()]];
    const subs: IDisposable[] = [];
    for (const [side, ed] of sides) {
      const hover = ed.createDecorationsCollection();
      subs.push({ dispose: () => hover.clear() });
      subs.push(ed.onMouseMove((e) => {
        const n = e.target.position?.lineNumber;
        if (!n) { hover.clear(); return; }
        hover.set([{ range: lineRange(n), options: { lineNumberClassName: 'cw-dc-plus', lineNumberHoverMessage: { value: 'Click to comment on this line' } } }]);
      }));
      subs.push(ed.onMouseLeave(() => hover.clear()));
      subs.push(ed.onMouseDown((e) => {
        const n = e.target.position?.lineNumber;
        if (!n || !GUTTER.has(e.target.type as number)) return;
        const d = draftFor(ed, side, n);
        if (d) { setDraft(d); setNote(''); }
      }));
    }
    return () => { for (const s of subs) s.dispose(); };
  }, [editor]);

  // Lines with a comment written on this very diff, and the line being commented on now.
  useEffect(() => {
    const cols = { old: editor.getOriginalEditor().createDecorationsCollection(), new: editor.getModifiedEditor().createDecorationsCollection() };
    for (const side of ['old', 'new'] as const) {
      const here = list.filter((c) => c.path === diff.path && c.view === view && c.diffHash === hash && c.side === side);
      const marks: MonacoTypes.IModelDeltaDecoration[] = here.map((c) => ({
        range: lineRange(c.line),
        options: { isWholeLine: true, className: 'cw-dc-line', lineNumberClassName: 'cw-dc-has', hoverMessage: { value: c.note, supportHtml: false, isTrusted: false } },
      }));
      if (draft?.side === side) marks.push({ range: lineRange(draft.line), options: { isWholeLine: true, className: 'cw-dc-draft' } });
      cols[side].set(marks);
    }
    return () => { cols.old.clear(); cols.new.clear(); };
  }, [editor, list, diff.path, view, hash, draft]);

  const add = () => {
    if (!draft) return;
    const words = text.trim();
    if (!words) { setNote('Type the comment first.'); return; }
    if (words.length > MAX_NOTE) { setNote(`A comment holds at most ${MAX_NOTE.toLocaleString()} characters.`); return; }
    if (list.length >= MAX_COMMENTS) { setNote(`${MAX_COMMENTS} comments are waiting already. Send them first.`); return; }
    const c: DiffComment = {
      id: newId(), path: diff.path, side: draft.side, line: draft.line, lineText: draft.lineText, ...(draft.lineTooLong ? { lineTooLong: true } : {}),
      note: words, view, diffHash: hash, at: Date.now(),
      ref: diff.hash ? { kind: 'commit', hash: diff.hash } : { kind: 'uncommitted', staged: diff.staged, at: Date.now() },
    };
    if (!setList([...list, c])) { setNote(`This browser wouldn't keep the comment: its storage is blocked or full, or ${MAX_TOTAL} comments are waiting across your projects already.`); return; }
    setDraft(null); setText(''); setNote('');
  };
  const byLine = () => {
    const n = Number(byNumber.line);
    const ed = byNumber.side === 'new' ? editor.getModifiedEditor() : editor.getOriginalEditor();
    const d = Number.isInteger(n) ? draftFor(ed, byNumber.side, n) : null;
    if (!d) { setNote(`There is no line ${byNumber.line || '(none)'} in ${sideWords(byNumber.side)}.`); return; }
    setDraft(d); setNote('');
    ed.revealLineInCenter(n);
  };

  return (
    <div className="cw-dc" role="region" aria-label="Comment on lines of this diff" data-testid="diff-comments">
      {draft ? (
        <div className="cw-dc-draftbox">
          <div className="cw-dc-row">
            <b>Comment on line {draft.line} of {sideWords(draft.side)}</b>
            <span className="mono ellipsis grow cw-dc-quote" title={draft.lineText}>{draft.lineTooLong ? '(a very long line: sent without its text)' : draft.lineText || '(empty line)'}</span>
          </div>
          <textarea ref={box} rows={3} value={text} maxLength={MAX_NOTE} aria-label="Your comment" placeholder="What should Claude change here, or what is wrong?"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { setDraft(null); setNote(''); }
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); add(); }
            }} data-testid="diff-comment-text" />
          <div className="cw-dc-row">
            <span className="muted grow">Ctrl+Enter adds it. Comments wait here, in this browser, until you send them.</span>
            <button className="btn sm" onClick={() => { setDraft(null); setNote(''); }}>Cancel</button>
            <button className="btn sm primary" onClick={add} data-testid="diff-comment-add">Add comment</button>
          </div>
        </div>
      ) : (
        <div className="cw-dc-row cw-dc-hint">
          <span className="muted grow">Click a line number to comment on that line, or</span>
          <label>line <input type="number" min={1} value={byNumber.line} onChange={(e) => setByNumber({ ...byNumber, line: e.target.value })} style={{ width: 70 }} aria-label="Line number to comment on" /></label>
          <select value={byNumber.side} onChange={(e) => setByNumber({ ...byNumber, side: e.target.value as Side })} aria-label="Which side">
            <option value="new">new (right)</option>
            <option value="old">old (left)</option>
          </select>
          <button className="btn sm" onClick={byLine} data-testid="diff-comment-byline">Comment</button>
        </div>
      )}
      {note && <div className="files-banner warn" role="alert">{note}</div>}
      <CommentBar project={cwd} session={session} list={list} setList={setList} shown={shown} />
    </div>
  );
}
