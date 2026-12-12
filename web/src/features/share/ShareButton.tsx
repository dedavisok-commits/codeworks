import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Field, Input, Select, Spinner, Text, tokens } from '@fluentui/react-components';
import { api, ApiError } from '../../lib/api';
import type { SlotProps } from '../types';
import type { ShareList, ShareView } from './types';

/**
 * Share: a button in the Preview toolbar, shown only where Share works (a clean server). The dialog says first what a
 * link exposes, then takes the dev server, ONE email address and how long; the server checks everything again and fails closed.
 * Live links show their address with Copy and Stop. Nothing is made until the person presses Make the link.
 */

const STATE_WORDS: Record<string, string> = { starting: 'Starting the link...', checking: 'Checking that the link asks for the email code...', live: 'Live', ended: 'Ended' };
const minutesWords = (m: number) => (m < 60 ? `${m} minutes` : m === 60 ? '1 hour' : `${m / 60} hours`);
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function Row({ s, onStop }: { s: ShareView; onStop(id: string): void }) {
  const [note, setNote] = useState('');
  const copy = async () => { try { await navigator.clipboard.writeText(s.url); setNote('Copied.'); } catch { setNote("Couldn't copy: select the address and copy it."); } };
  return (
    <div role="group" aria-label={`Link for ${s.email}`} data-testid="share-row" style={{ display: 'grid', gap: 3, padding: '6px 8px', background: tokens.colorNeutralBackground2, borderRadius: 6 }}>
      <Text size={200}><b>{s.email}</b> · port {s.port} · {STATE_WORDS[s.state] ?? s.state}{s.state === 'live' ? ` until ${clock(s.endsAt)}` : ''}</Text>
      {s.state === 'live' && s.url && <code style={{ fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, overflowWrap: 'anywhere' }}>{s.url}</code>}
      {s.state === 'ended' && <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>{s.endWords}{s.note ? ` ${s.note}` : ''}</Text>}
      {s.state !== 'ended' && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {s.state === 'live' && s.url && <Button size="small" onClick={() => void copy()}>Copy link</Button>}
          <Button size="small" onClick={() => onStop(s.id)} data-testid="share-stop">Stop sharing</Button>
          {note && <Text size={100} role="status">{note}</Text>}
        </div>
      )}
    </div>
  );
}

export function ShareDialog({ project, list, reload, onClose, loadErr = '' }: { project: string; list: ShareList; reload(): Promise<void>; onClose(): void; loadErr?: string }) {
  const [picked, setPort] = useState(list.ports[0] ? String(list.ports[0].port) : '');
  // The list can change while the dialog is open (it reloads as it opens): a pick that is no longer listed falls back to the first one.
  const port = list.ports.some((p) => String(p.port) === picked) ? picked : list.ports[0] ? String(list.ports[0].port) : '';
  const [email, setEmail] = useState('');
  const [minutes, setMinutes] = useState(String(list.limits.defaultMinutes));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const pending = list.shares.some((s) => s.state === 'starting' || s.state === 'checking');
  const liveOnes = list.shares.filter((s) => s.state !== 'ended');

  useEffect(() => {
    if (!pending && !liveOnes.length) return;
    const t = setInterval(() => { void reload(); }, pending ? 2000 : 15000);
    return () => clearInterval(t);
  }, [pending, liveOnes.length, reload]);

  const make = async () => {
    setBusy(true); setErr('');
    try { await api('/api/share', { body: { project, port: Number(port), email, minutes: Number(minutes) } }); setEmail(''); await reload(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  const stop = async (id: string) => {
    setErr('');
    try { await api('/api/share/stop', { body: { id } }); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    await reload();
  };

  return (
    <Dialog open onOpenChange={(_, d) => { if (!d.open) onClose(); }}>
      <DialogSurface style={{ maxWidth: 640, width: 'calc(92vw / var(--cw-scale, 1))' }}>
        <DialogBody>
          <DialogTitle>Share this preview</DialogTitle>
          <DialogContent style={{ display: 'grid', gap: 8, maxHeight: 'calc(70dvh / var(--cw-scale, 1))', overflow: 'auto' }}>
            <Text size={200} data-testid="share-exposes">
              A link on the internet to this project's running dev server, for one person. When they open it, Cloudflare sends a one-time code to
              the email address you give, and only that address gets in. Once in, they see everything this dev server answers: it can hand out any file
              this server's user can read, and anything it passes requests on to, and whatever its pages can do (forms, saving to its database). CodeWorks'
              forwarder in front of it blocks the common secret paths (names starting with a dot like .env and .git, /@fs/, database and key files), but it
              is not a wall. The email address goes to Cloudflare. The link ends when its time
              is up, when you stop it, when the dev server stops, or when CodeWorks restarts.
            </Text>
            <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>
              Before the link is made, CodeWorks asks the dev server for files it must never hand out (like .env and .git) and refuses if it does. These
              checks find known mistakes only: no known problems found is not the same as safe.
            </Text>
            {list.ports.length === 0 && <Text size={200} role="status">No dev server of this project is running that CodeWorks recognises. Start it, then open this again.</Text>}
            {list.ports.length > 0 && (
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 2fr) minmax(0, 1fr)', gap: 8 }}>
                <Field label="Dev server">
                  <Select value={port} onChange={(_, d) => setPort(d.value)}>
                    {list.ports.map((p) => <option key={p.port} value={String(p.port)}>{p.title}</option>)}
                  </Select>
                </Field>
                <Field label="Their email address">
                  <Input type="email" value={email} onChange={(_, d) => setEmail(d.value)} placeholder="friend@example.com" />
                </Field>
                <Field label="For">
                  <Select value={minutes} onChange={(_, d) => setMinutes(d.value)}>
                    {list.limits.durations.map((m) => <option key={m} value={String(m)}>{minutesWords(m)}</option>)}
                  </Select>
                </Field>
              </div>
            )}
            {busy && <Spinner size="tiny" label="Checking the dev server..." />}
            {loadErr && <Text size={200} role="status" style={{ color: tokens.colorPaletteDarkOrangeForeground1 }}>Couldn't refresh the list ({loadErr}); showing the last one. It tries again on its own.</Text>}
            {err && <Text size={200} role="alert" style={{ color: tokens.colorPaletteDarkOrangeForeground1 }}>{err}</Text>}
            {list.shares.map((s) => <Row key={s.id} s={s} onStop={(id) => void stop(id)} />)}
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" disabled={busy || !port || !email.trim()} onClick={() => void make()} data-testid="share-make">Make the link</Button>
            <Button appearance="subtle" onClick={onClose}>Close</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export default function ShareButton({ session }: SlotProps['preview.button']) {
  const project = session.cwd;
  const [list, setList] = useState<ShareList | null>(null);
  const [open, setOpen] = useState(false);
  const [loadErr, setLoadErr] = useState('');
  // Worth trying again by itself: no answer at all, or a server error (5xx). A 4xx is the server's own no, so it isn't asked again on a timer.
  const [retryable, setRetryable] = useState(false);
  // A failed reload keeps the last list (and the open dialog with its Stop sharing buttons); only the server's own answer hides Share.
  const reload = useCallback(async () => {
    try { setList(await api<ShareList>(`/api/share?project=${encodeURIComponent(project)}`)); setLoadErr(''); setRetryable(false); } catch (e) { setLoadErr(e instanceof Error ? e.message : String(e)); setRetryable(!(e instanceof ApiError) || e.status >= 500); }
  }, [project]);
  useEffect(() => { if (!session.host && project) void reload(); }, [session.host, project, reload]);
  // With the dialog closed, the button's count is kept current while any link isn't over (its time runs out, a check fails).
  const pending = (list?.shares ?? []).some((s) => s.state === 'starting' || s.state === 'checking');
  const notEnded = (list?.shares ?? []).filter((s) => s.state !== 'ended').length;
  // A first load that failed for a moment (no answer, or a 5xx) is tried again every 15 seconds too, so Share isn't hidden for good.
  const firstFailed = !list && !!loadErr && retryable;
  useEffect(() => {
    if (open || (!pending && !notEnded && !firstFailed)) return;
    const t = setInterval(() => { void reload(); }, pending ? 2000 : 15000);
    return () => clearInterval(t);
  }, [open, pending, notEnded, firstFailed, reload]);
  // Not for sessions on other boxes, and only where Share works (a clean server).
  if (session.host || !list || list.available !== true) return null;
  const live = (list.shares ?? []).filter((s) => s.state === 'live').length;
  return (
    <>
      <button className="btn sm" data-testid="share-open" title="Give one person a link to this dev server" aria-label="Share" onClick={() => { void reload(); setOpen(true); }}>
        {live ? `Share (${live} live)` : 'Share'}
      </button>
      {open && <ShareDialog project={project} list={{ ...list, ports: list.ports ?? [], shares: list.shares ?? [], limits: { durations: list.limits?.durations ?? [15, 60, 240], defaultMinutes: list.limits?.defaultMinutes ?? 60, maxActive: list.limits?.maxActive ?? 3 } }} reload={reload} loadErr={loadErr} onClose={() => setOpen(false)} />}
    </>
  );
}
