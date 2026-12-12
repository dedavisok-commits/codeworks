import { useEffect, useState } from 'react';
import {
  Button, Checkbox, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, MessageBar, MessageBarBody, Textarea, tokens,
} from '@fluentui/react-components';
import { api } from '../../lib/api';
import { openHelp } from '../../help/open';
import type { SlotProps } from '../types';

/**
 * The office-hours packet (server: server/src/features/office-hours/). "I'm stuck" opens a dialog: a box for the
 * student's own words, a tick for each part of the page, the page itself as it will be copied, and Copy and Download. The
 * page is built on the server from what CodeWorks saw in this session, masked; nothing is sent anywhere: the student
 * carries it to office hours, an email or a forum post.
 */

export const PARTS = ['words', 'prompts', 'errors', 'tried', 'files', 'commits', 'git'] as const;
type Part = (typeof PARTS)[number];
interface Page { text: string; cut: boolean; counts: Record<Part, number>; titles: Record<Part, string> }
/** The choices a page was built for: Copy and Download are allowed only while they are the ones shown. */
export const choicesKey = (words: string, parts: readonly Part[]) => JSON.stringify([words, parts]);
/** The browser's time zone, for the page's times. */
const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return undefined; } };

/** How long the dialog waits after the last change before it asks for the page again. */
export const PAGE_WAIT_MS = 400;

export function StuckDialog({ session, onClose }: { session: string; onClose(): void }) {
  const [words, setWords] = useState('');
  const [parts, setParts] = useState<Part[]>([...PARTS]);
  const [page, setPage] = useState<(Page & { key: string }) | null>(null);
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');
  const key = choicesKey(words, parts);
  useEffect(() => {
    let gone = false;
    const asked = choicesKey(words, parts);
    const timer = setTimeout(() => {
      api<Page>('/api/office-hours', { body: { session, words, parts, tz: zone() } })
        .then((p) => { if (!gone) { setPage({ ...p, key: asked }); setErr(''); } })
        // A failed rebuild leaves nothing to copy: the old page was for other choices.
        .catch((e: Error) => { if (!gone) { setPage(null); setErr(e.message); } });
    }, PAGE_WAIT_MS);
    return () => { gone = true; clearTimeout(timer); };
  }, [session, words, parts]);
  /** The page shown is the one for the choices on screen: only then can it be copied or downloaded. */
  const ready = !!page && page.key === key;
  const toggle = (p: Part, on: boolean) => setParts((cur) => PARTS.filter((x) => (x === p ? on : cur.includes(x))));
  const copy = async () => {
    if (!page || !ready) return;
    try { await navigator.clipboard.writeText(page.text); setDone('Copied. Paste it where you ask for help.'); } catch { setErr("The browser didn't allow copying: use Download instead."); }
  };
  const download = () => {
    if (!page || !ready) return;
    const href = URL.createObjectURL(new Blob([page.text], { type: 'text/markdown;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = href; a.download = `im-stuck-${new Date().toISOString().slice(0, 10)}.md`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
    setDone('Downloaded.');
  };
  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface aria-label="I'm stuck: a page to take to office hours" style={{ maxWidth: 760 }}>
        <DialogBody>
          <DialogTitle>I&apos;m stuck</DialogTitle>
          <DialogContent>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <MessageBar intent="warning"><MessageBarBody>
                Read this before you share it. Anything that looked like a key or password was hidden, but the masking works by patterns and can
                miss something, and your prompts may hold personal details. CodeWorks sends this nowhere: you copy or download it yourself.{' '}
                <Button appearance="transparent" size="small" style={{ padding: 0, minWidth: 0, verticalAlign: 'baseline' }} onClick={() => openHelp('office-hours')}>How it works</Button>
              </MessageBarBody></MessageBar>
              {err && <MessageBar intent="error" data-testid="oh-error"><MessageBarBody>{err}</MessageBarBody></MessageBar>}
              <Field label="What are you stuck on? (your own words, at the top of the page)">
                <Textarea value={words} onChange={(_, d) => setWords(d.value)} resize="vertical" data-testid="oh-words" />
              </Field>
              <fieldset style={{ border: `1px solid ${tokens.colorNeutralStroke2}`, borderRadius: 4, padding: '4px 10px' }}>
                <legend>What goes in the page</legend>
                {PARTS.map((p) => (
                  <Checkbox key={p} data-testid={`oh-part-${p}`} checked={parts.includes(p)} onChange={(_, d) => toggle(p, d.checked === true)}
                    label={`${page?.titles?.[p] ?? p}${page ? ` (${page.counts?.[p] ?? 0})` : ''}`} />
                ))}
              </fieldset>
              <Field label={!ready ? (page ? 'The page (updating…)' : 'The page') : page?.cut ? 'The page (its end was left out: it is capped)' : 'The page, exactly as it will be copied'}>
                <pre data-testid="oh-page" tabIndex={0} aria-label="The page" style={{ maxHeight: 280, overflow: 'auto', margin: 0, padding: 8, whiteSpace: 'pre-wrap', fontSize: 12, background: tokens.colorNeutralBackground3, borderRadius: 4 }}>
                  {page?.text ?? '…'}
                </pre>
              </Field>
              {done && <span role="status" data-testid="oh-done">{done}</span>}
            </div>
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabled={!ready} onClick={() => void copy()} data-testid="oh-copy">{ready || !page ? 'Copy' : 'Updating…'}</Button>
            <Button disabled={!ready} onClick={download} data-testid="oh-download">Download</Button>
            <Button appearance="secondary" onClick={onClose} data-testid="oh-close">Close</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** The Conversation window's header button (slot conversation.header). */
export default function StuckButton({ session }: SlotProps['conversation.header']) {
  const [open, setOpen] = useState(false);
  // Not for sessions on other boxes (the server can't make a packet for them).
  if (session.host) return null;
  return (
    <>
      <button className="btn sm ghost" data-testid="oh-open" title="Build a short page of what happened in this session, to take to office hours" aria-label="I'm stuck: make a page to take to office hours" onClick={() => setOpen(true)}>I&apos;m stuck</button>
      {open && <StuckDialog session={session.id} onClose={() => setOpen(false)} />}
    </>
  );
}
