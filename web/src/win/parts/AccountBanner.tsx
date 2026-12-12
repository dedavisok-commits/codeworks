import { useEffect, useState } from 'react';
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, Text, makeStyles, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import type { SessionView, Settings } from '../../lib/types';
import { openSheet, carrySettings } from './actions';
import { resumeCheck } from './folderMates';
import { accountName, useAccounts, type AccountInfo } from './AccountTag';

type Id = '1' | '2';
type Win = { percent: number; resetsAt: string } | null;
export type AccountLimits = { at?: number; fiveHour: Win; week: Win } | null | undefined;
export type LimitsByAccount = Partial<Record<Id, AccountLimits>>;

const useStyles = makeStyles({
  bar: { display: 'grid', gap: '6px', padding: '8px 12px', borderTop: `1px solid ${tokens.colorNeutralStroke2}`, background: tokens.colorNeutralBackground2 },
  out: { borderLeft: `4px solid ${tokens.colorPaletteRedBorder2}` },
  near: { borderLeft: `4px solid ${tokens.colorPaletteMarigoldBorder2}` },
  row: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  muted: { color: tokens.colorNeutralForeground3 },
});

/** "6:20pm" (the clock time, the way Claude's own /usage writes it). */
const clock = (d: Date) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, '').toLowerCase();
/** When a window comes back: just the time if that is today, otherwise with the day ("Sat Oct 24, 6:20pm"). */
export function backAt(resetsAt: string, now = Date.now(), withDay = false): string {
  const d = new Date(resetsAt);
  if (Number.isNaN(d.getTime())) return '';
  const same = d.toDateString() === new Date(now).toDateString();
  return same && !withDay ? clock(d) : `${d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}, ${clock(d)}`;
}

type Kind = 'five' | 'week';
/** The window of one account that is used up (≥100% and not reset yet), the 5-hour one first; the soonest return of the two if both. */
export interface AccountState { out: { kind: Kind; at: string } | null; near: Array<{ kind: Kind; percent: number }> }
export function stateOf(l: AccountLimits, now = Date.now()): AccountState {
  const out: Array<{ kind: Kind; at: string; t: number }> = [];
  const near: AccountState['near'] = [];
  for (const [kind, w] of [['five', l?.fiveHour], ['week', l?.week]] as const) {
    if (!w) continue;
    const t = w.resetsAt ? new Date(w.resetsAt).getTime() : NaN;
    if (w.percent >= 100 && Number.isFinite(t) && t > now) out.push({ kind, at: w.resetsAt, t });
    else if (w.percent >= 90 && w.percent < 100 && !(Number.isFinite(t) && t <= now)) near.push({ kind, percent: Math.round(w.percent) });
  }
  // Used up in both windows: it is back when the later one resets (it needs both), so name that one.
  out.sort((a, b) => b.t - a.t);
  return { out: out[0] ? { kind: out[0].kind, at: out[0].at } : null, near };
}
const kindName = (k: Kind) => (k === 'five' ? '5-hour limit' : 'weekly limit');
const kindShort = (k: Kind) => (k === 'five' ? '5-hour' : 'weekly');
const pct = (w: Win | undefined) => (w ? `${Math.round(w.percent)}%` : '–');
/** "claude2: 5-hour 0% · week 0%" for the Move button's line. */
export const roomLine = (name: string, l: AccountLimits) => (l ? `${name}: ${!l.fiveHour && l.week ? '' : `5-hour ${pct(l.fiveHour)} · `}week ${pct(l.week)}` : `${name}: no reading yet`);

/** The limits per account: the store's per-account readings, with Main falling back to the older single `limits`. */
export function useLimitsByAccount(): LimitsByAccount {
  const by = useApp((a) => (a as unknown as { limitsByAccount?: LimitsByAccount }).limitsByAccount);
  const main = useApp((a) => a.limits);
  return { ...by, '1': by?.['1'] ?? main };
}

/**
 * Above the Conversation window's message box, on this server with two Claude accounts: when the session's account has
 * used up its 5-hour or weekly limit, say so and when it is back, and offer the move to the other account (the same
 * move as the Account button, same question first), with the other account's room beside it. At 90% a quieter heads-up.
 * Nothing while the limits are fine, and never for a session on another box.
 */
export function AccountBanner({ session }: { session: SessionView }) {
  const s = useStyles();
  const accounts = useAccounts();
  const limits = useLimitsByAccount();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // Redrawn every 30 s, so the banner goes by itself once the limit has reset.
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const h = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(h); }, []);
  if (session.host || accounts.length < 2) return null;
  const here: Id = session.account === '2' ? '2' : '1';
  const otherId: Id = here === '2' ? '1' : '2';
  const other = accounts.find((a) => a.id === otherId);
  const hereName = accountName(here, accounts);
  const otherName = other?.name ?? accountName(otherId, accounts);
  const mine = stateOf(limits[here], now);
  const theirs = stateOf(limits[otherId], now);
  if (!mine.out && !mine.near.length) return null;

  const canMove = !!session.tmux && session.status !== 'done' && session.status !== 'failed';
  const move = async () => {
    setAsk(false); setBusy(true); setErr('');
    try {
      const r = await api<{ tmux: string; sessionId: string; cwd?: string }>(`/api/sessions/${encodeURIComponent(session.tmux!)}/move-account`, { body: {} });
      await openSheet({ sessionId: r.sessionId, tmux: r.tmux, cwd: r.cwd ?? session.cwd });
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  if (!mine.out) {
    return (
      <div className={`${s.bar} ${s.near}`} data-testid="account-banner" data-level="near">
        <div className={s.row}>
          <Text size={200} style={{ color: tokens.colorPaletteMarigoldForeground1 }}>
            {hereName} is nearly out: {mine.near.map((n) => `${kindShort(n.kind)} ${n.percent}%`).join(', ')}
          </Text>
        </div>
      </div>
    );
  }

  const otherOut = theirs.out;
  const first = otherOut && new Date(otherOut.at).getTime() < new Date(mine.out.at).getTime() ? { name: otherName, at: otherOut.at, kind: otherOut.kind } : { name: hereName, at: mine.out.at, kind: mine.out.kind };
  const text = `${hereName} has used up its ${kindName(mine.out.kind)} (back at ${backAt(mine.out.at, now, mine.out.kind === 'week')}). Claude keeps going only on paid usage credits, if you have them turned on.`;
  return (
    <div className={`${s.bar} ${s.out}`} data-testid="account-banner" data-level="out">
      <div className={s.row}>
        <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }} data-testid="account-banner-text">{text}</Text>
      </div>
      {otherOut ? (
        <Text size={200} className={s.muted} data-testid="account-banner-both">
          {otherName} is out too ({kindName(otherOut.kind)}). The first one back is {first.name}, at {backAt(first.at, now, first.kind === 'week')}.
        </Text>
      ) : other?.loggedIn && canMove ? (
        <div className={s.row}>
          <Button size="small" appearance="primary" data-testid="account-banner-move" disabled={busy || session.status === 'working' || session.subagents.length > 0} onClick={() => setAsk(true)}>Move to {otherName}</Button>
          <Text size={200} className={s.muted} data-testid="account-banner-room">{roomLine(otherName, limits[otherId])}</Text>
          {session.status === 'working' && <Text size={200} className={s.muted}>(once Claude has stopped working)</Text>}
        </div>
      ) : other && !other.loggedIn ? (
        <Text size={200} className={s.muted}>{otherName} isn't signed in, so there is nothing to move to yet.</Text>
      ) : null}
      {err && <Text size={200} style={{ color: tokens.colorPaletteRedForeground1 }}>{err}</Text>}
      {ask && (
        <Dialog open onOpenChange={(_, d) => { if (!d.open) setAsk(false); }}>
          <DialogSurface style={{ maxWidth: 560 }}>
            <DialogBody>
              <DialogTitle>Move this session to {otherName}?</DialogTitle>
              <DialogContent style={{ display: 'grid', gap: 10 }}>
                <Text>CodeWorks will close it and open the same conversation again on your {otherName} Claude account, in the same tab. From then on it uses {otherName}'s usage instead of {hereName}'s. Its model, mode, effort, name and Remote Control stay as they are.</Text>
                {session.launch?.coordinator && <Text>It is a Coordinator session: it comes back as one, with the same Opus coordinator you talk to.</Text>}
                {session.launch?.remoteControl && <Text>It has Remote Control on: after the move it shows in the Claude app of the {otherName} account, not {hereName}'s.</Text>}
                <Text>Anything Claude is still running in the background (a subagent, a dev server or other background command, a /loop) would stop, so CodeWorks won't move it while that runs.</Text>
              </DialogContent>
              <DialogActions>
                <Button appearance="secondary" onClick={() => setAsk(false)}>Cancel</Button>
                <Button appearance="primary" data-testid="account-banner-confirm" onClick={() => void move()}>Move to {otherName}</Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </div>
  );
}

/**
 * Beside "Remove tab" on a session that has ended or failed: start the same conversation again on the other account
 * (from the folder it was started in, with the model, mode, effort and Remote Control it had). Only for sessions on
 * this server, with two accounts and the other one signed in.
 */
export function ResumeOnOther({ session }: { session: SessionView }) {
  const accounts = useAccounts();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (session.host || accounts.length < 2) return null;
  const otherId: Id = session.account === '2' ? '1' : '2';
  const other: AccountInfo | undefined = accounts.find((a) => a.id === otherId);
  if (!other?.loggedIn) return null;
  const resume = async () => {
    setBusy(true); setErr('');
    try {
      // Other sessions already running in this folder: said first, as Resume on Home does (folderMates.ts).
      if (!(await resumeCheck(session.cwd, session.host, session.id))) return;
      const st = useApp.getState().settings as Settings | null;
      const c = carrySettings(session, st);
      const r = await api<{ tmux: string; sessionId: string }>('/api/sessions', { body: { project: session.cwd, resume: session.id, account: otherId, model: c.model, permissionMode: c.permissionMode, effort: c.effort, remoteControl: c.remoteControl, ...(c.coordinator ? { coordinator: c.coordinator } : {}), ...(c.parts ? { parts: c.parts } : {}), allowBypass: st?.allowBypass !== false || session.bypassAvailable === true || c.permissionMode === 'bypassPermissions' } });
      await openSheet({ sessionId: r.sessionId, tmux: r.tmux, cwd: session.cwd });
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <>
      <Button disabled={busy} data-testid="resume-on-other" onClick={() => void resume()}>Resume on {other.name}</Button>
      {err && <Text style={{ color: tokens.colorPaletteRedForeground1 }}>{err}</Text>}
    </>
  );
}
