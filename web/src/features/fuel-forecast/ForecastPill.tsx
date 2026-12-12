import { useState } from 'react';
import { Button, Popover, PopoverSurface, PopoverTrigger, Text } from '@fluentui/react-components';
import { useApp } from '../../store/app';
import { holdQueue, stopNow, useForecast, type AccountForecast, type Share } from './useForecast';
import { labelFor } from '../../win/Shell';
import { howText, pillText, sentence } from './text';

/**
 * The Fuel forecast's pill in the top bar (slot topbar.item): nothing while no limit is heading for the wall before its reset;
 * otherwise "5-hour limit in ~25 to 60 min". The card says it in full, lists the sessions using the fuel with their share and
 * offers, per session, to hold its waiting jobs or to stop it now (Esc, which can cut a step short), and "How was this worked
 * out?" shows the readings and the time spans used. It only warns and offers: the decision is the person's.
 */
/** A row's name: what the session is called everywhere else, so two sessions in one project can be told apart. */
function useLabel() {
  const projects = useApp((a) => a.projects);
  const sessions = useApp((a) => a.sessions);
  return (s: Share) => { const v = sessions.find((x) => x.id === s.sessionId); return v ? labelFor(v, projects) : s.project || 'a session'; };
}

function SessionRow({ s, say, label }: { s: Share; say(t: string): void; label: string }) {
  const session = useApp((a) => a.sessions.find((x) => x.id === s.sessionId));
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<string>) => { setBusy(true); try { say(await f()); } catch (e) { say((e as Error).message); } finally { setBusy(false); } };
  // Esc denies or closes a question that is waiting unread, so Stop is offered only while Claude is working (as the other Stop buttons do).
  const working = session?.status === 'working';
  return (
    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }} data-testid="forecast-session">
      <Text size={200} style={{ minWidth: 150 }}>{label} · {Math.round(s.share * 100)}%</Text>
      {s.handsOff ? <Text size={100} style={{ opacity: 0.8 }}>automatic desk: no buttons</Text> : <>
        <Button size="small" disabled={busy || s.waiting === 0} data-testid="forecast-hold" aria-label={`Hold the waiting jobs of ${label}`}
          onClick={() => void run(async () => { const r = await holdQueue(s.sessionId); return `Held ${r.held} job${r.held === 1 ? '' : 's'} of ${label}.`; })}>
          Hold its queue ({s.waiting})
        </Button>
        <Button size="small" disabled={busy || !session?.tmux || !working} data-testid="forecast-stop" aria-label={`Stop ${label} now. This can cut a step short.`}
          onClick={() => void run(async () => {
            // Looked at again at the press: it may have stopped to ask a question since the card was drawn.
            const now = useApp.getState().sessions.find((x) => x.id === s.sessionId);
            if (!now?.tmux || now.status !== 'working') return `${label} is not working now, so there is nothing to stop.`;
            await stopNow(now.tmux);
            return `Sent Stop to ${label}.`;
          })}>
          Stop it now
        </Button>
      </>}
    </div>
  );
}

function AccountCard({ a, now, many }: { a: AccountForecast; now: number; many: boolean }) {
  const labelOf = useLabel();
  const showHidden = useApp((x) => x.showHidden);
  const rows = a.shares.filter((s) => showHidden || !s.hidden);
  const shown: AccountForecast = { ...a, shares: rows };
  const [said, setSaid] = useState('');
  const [how, setHow] = useState(false);
  return (
    <div style={{ display: 'grid', gap: 6 }} data-testid={`forecast-account-${a.id}`}>
      {many && <Text weight="semibold" size={200}>{a.name}</Text>}
      <Text size={200} data-testid="forecast-sentence">{sentence(shown, now, labelOf)}</Text>
      {a.forecast.show && rows.length > 0 && (
        <div style={{ display: 'grid', gap: 4 }}>
          <Text size={200} weight="semibold">Pause which?</Text>
          {rows.map((s) => <SessionRow key={s.sessionId} s={s} say={setSaid} label={labelOf(s)} />)}
          <Text size={100} style={{ opacity: 0.8 }}>Stop it now sends Esc, which can cut a step short. Holding the queue only stops its waiting jobs from going.</Text>
        </div>
      )}
      {said && <Text size={200} role="status" data-testid="forecast-said">{said}</Text>}
      <Button size="small" appearance="subtle" aria-expanded={how} data-testid="forecast-how" onClick={() => setHow(!how)}>How was this worked out?</Button>
      {how && (
        <div style={{ display: 'grid', gap: 2 }} data-testid="forecast-how-text">
          {a.how.map((l, i) => <Text key={i} size={200}>{howText(l)}</Text>)}
          {a.note && <Text size={100} style={{ opacity: 0.8 }}>{a.note}</Text>}
        </div>
      )}
    </div>
  );
}

export default function ForecastPill() {
  const { status, error } = useForecast();
  // It can't be read at all (not a refresh that failed once while an earlier answer is still on screen): say so, small, rather than vanish.
  if (!status && error) return <span className="muted" style={{ fontSize: 11 }} role="status" data-testid="forecast-error">Fuel forecast: {error}</span>;
  const text = status ? pillText(status.accounts) : null;
  if (!status || !text) return null;
  const shown = status.accounts.filter((a) => a.forecast.show);
  return (
    <Popover positioning="below-end" withArrow>
      <PopoverTrigger disableButtonEnhancement>
        <button type="button" className="cw-credits" style={{ background: '#a16207' }} data-testid="forecast-pill" aria-label={`Fuel forecast: ${text}. Open for details.`}>⏳ {text}</button>
      </PopoverTrigger>
      <PopoverSurface style={{ maxWidth: 460 }} data-testid="forecast-card">
        <div style={{ display: 'grid', gap: 10 }}>
          <Text weight="semibold">Fuel forecast</Text>
          {shown.map((a) => <AccountCard key={a.id} a={a} now={status.now} many={status.accounts.length > 1} />)}
          <Text size={100} style={{ opacity: 0.8 }}>A forecast, not a limit: it assumes the work goes on at the same pace and only warns. To stop at a ceiling, use the Hard fuel stop.</Text>
        </div>
      </PopoverSurface>
    </Popover>
  );
}
