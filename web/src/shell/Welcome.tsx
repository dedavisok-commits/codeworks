import { useEffect, useState } from 'react';
import { FluentProvider, Card, Field, Input, Button, Text, Title2, Title3, MessageBar, MessageBarBody, Link, Checkbox } from '@fluentui/react-components';
import { api, ApiError, NOT_LOGGED_IN, setCsrf, signedIn } from '../lib/api';
import { setOwner } from '../lib/owner';
import type { EditionInfo, SetupStage } from '../lib/edition';
import { darkTheme, lightTheme, autoScale } from '../win/theme';
import { UNREACHABLE } from './Login';
import { signedInText, useClaudeSignIn } from '../panels/Settings/ClaudeSignIn';

/** The shortest password CodeWorks takes (server/src/routes/auth.ts MIN_PASSWORD_LENGTH). */
const MIN_PASSWORD = 12;
const ASK_NEW = 'Ask for a new temporary password.';
/** Said when this browser's setup login is gone before the owner picked a password: only a new temporary one helps. */
export const LOST_AT_PASSWORD = `The sign-in from step 1 has ended (you signed out, used another browser, or a day went by) before you picked your password. A new temporary password is needed to carry on. ${ASK_NEW}`;

/** What a standalone install's Welcome page says before its password is set: the first account is made on the server's
 *  command line, never by a web page (server/src/cli/setup.ts set-password). */
export const SET_ON_SERVER = 'Setup starts on the server itself: sign in to it over SSH and run the command below, which asks for your CodeWorks password. Then reload this page and sign in with it.';
export const SET_ON_SERVER_COMMAND = 'sudo codeworks-setup password';

const STEPS: Array<{ stage: SetupStage; label: string }> = [
  { stage: 'welcome', label: 'Temporary login' },
  { stage: 'password', label: 'Your password' },
  { stage: 'claude', label: 'Sign in to Claude' },
  { stage: 'name', label: 'Your name' },
];

/**
 * The Welcome page of a clean server (server/src/routes/setup.ts): shown instead of the
 * sign-in until setup is finished. Four steps: (1) the temporary user name and password the owner was given, (2) their
 * own CodeWorks password, (3) Sign in to Claude (or later, in Settings), (4) their first name. Then Home, and this page
 * is gone for good. Same look as the sign-in page (Login.tsx). On a standalone install (`firstAccount: 'server'`) there is
 * no temporary login: the password is set on the server's command line, the page says how until then, and it starts at
 * Sign in to Claude after the owner signs in with that password. On a server with a notice from the school (the Education
 * feature Consent step) one more step comes after the password: the notice, I agree or I do not agree.
 */
export default function Welcome({ setup, onDone }: { setup: NonNullable<EditionInfo['setup']>; onDone: () => void }) {
  const [stage, setStage] = useState<SetupStage>(setup.stage);
  /** A standalone install: the password was set on the server's command line, so there is no temporary login step. */
  const onServer = setup.firstAccount === 'server';
  const base = onServer ? [{ stage: 'password' as SetupStage, label: 'Your password (set on the server)' }, ...STEPS.slice(2)] : STEPS;
  // A server with a notice from the school (the Education feature Consent step) has one more step, after the password.
  const steps = setup.consent || setup.stage === 'consent'
    ? base.flatMap((s) => (s.stage === 'password' ? [s, { stage: 'consent' as SetupStage, label: 'The notice' }] : [s]))
    : base;
  /** A step's number in this server's own list. */
  const numberOf = (st: SetupStage) => steps.findIndex((s) => s.stage === st) + 1;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  /** Step 3 was skipped ("Do this later"): the step list shows a dash instead of a tick. null: not known yet (the page was reloaded past step 3). */
  const [claudeSkipped, setClaudeSkipped] = useState<boolean | null>(null);
  const [ready, setReady] = useState(setup.stage === 'welcome' || setup.stage === 'missing');
  /** This browser's setup login is gone (signed out, another browser, a day away): see `lostBody`. */
  const [lost, setLost] = useState(false);
  const dark = !window.matchMedia('(prefers-color-scheme: light)').matches;
  useEffect(() => { document.documentElement.style.setProperty('zoom', String(autoScale())); }, []);
  // Past the first step (the page was reloaded): this browser's login from the first step carries on, if it is there.
  useEffect(() => {
    if (ready || lost) return;
    api<{ csrf: string }>('/api/me').then((r) => { setCsrf(r.csrf); setReady(true); })
      .catch((err) => { if (err instanceof ApiError) setLost(true); else setError(UNREACHABLE); });
  }, [ready, lost]);

  // Reloaded after step 3: the server doesn't keep whether it was skipped, so ask whether Claude is signed in.
  useEffect(() => {
    if (!ready || lost || stage !== 'name' || claudeSkipped !== null) return;
    api<{ signedIn: boolean }>('/api/claude-login/status').then((r) => setClaudeSkipped(!r.signedIn)).catch(() => setClaudeSkipped(false));
  }, [ready, lost, stage, claudeSkipped]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await fn(); } catch (err) {
      // The login went while the page was open: say what to do instead of the server's bare words.
      if (err instanceof ApiError && ((err.status === 401 && err.message === NOT_LOGGED_IN) || (err.status === 403 && err.message === 'Setup not finished'))) setLost(true);
      else setError(err instanceof ApiError ? err.message : UNREACHABLE);
    } finally { setBusy(false); }
  };
  // Lost after the owner picked a password: that password signs in again and setup carries on. Before: a new temporary one.
  const lostBody = stage === 'password' || stage === 'welcome'
    ? <MessageBar intent="warning"><MessageBarBody data-testid="welcome-lost">{LOST_AT_PASSWORD}</MessageBarBody></MessageBar>
    : <SignInAgain busy={busy} run={run} onBack={() => { setLost(false); setReady(true); }} />;

  let body: React.ReactNode;
  if (stage === 'missing' && onServer) {
    body = (
      <MessageBar intent="warning"><MessageBarBody data-testid="welcome-on-server">
        {SET_ON_SERVER}<br /><code>{SET_ON_SERVER_COMMAND}</code>
      </MessageBarBody></MessageBar>
    );
  } else if (stage === 'missing') body = <MessageBar intent="warning"><MessageBarBody>Setup hasn't been started on this server yet. {ASK_NEW}</MessageBarBody></MessageBar>;
  else if (stage === 'welcome' && (setup.expired || setup.locked)) {
    body = <MessageBar intent="warning"><MessageBarBody>{setup.locked ? 'Too many wrong tries: this temporary password is locked.' : 'This temporary password has expired (it lasts 72 hours).'} {ASK_NEW}</MessageBarBody></MessageBar>;
  } else if (lost) body = lostBody;
  else if (!ready) body = error ? null : <Text>Loading…</Text>;
  else if (stage === 'welcome') body = <TempLogin busy={busy} run={run} onNext={() => setStage('password')} />;
  else if (stage === 'password') body = <OwnPassword busy={busy} run={run} onNext={() => setStage(setup.consent ? 'consent' : 'claude')} />;
  // Steps are numbered from this server's own list (a standalone install has no temporary login; a notice adds one).
  else if (stage === 'consent') body = <ConsentStep busy={busy} run={run} n={numberOf('consent')} onNext={() => setStage('claude')} />;
  else if (stage === 'claude') body = <ClaudeStep busy={busy} run={run} n={numberOf('claude')} onNext={(skipped) => { setClaudeSkipped(skipped); setStage('name'); }} />;
  else body = <FirstName busy={busy} run={run} n={numberOf('name')} onDone={onDone} />;

  const at = steps.findIndex((s) => s.stage === stage);
  return (
    <FluentProvider theme={dark ? darkTheme : lightTheme} style={{ minHeight: `calc(100dvh / ${autoScale()})`, display: 'grid', placeItems: 'center', padding: 16, background: dark ? '#202020' : '#f3f3f3' }}>
      <Card style={{ width: `min(520px, calc(92vw / ${autoScale()}))`, padding: 32, gap: 18 }} data-cw-signin="" data-testid="welcome">
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <img src="/icon.svg" width={48} height={48} alt="" />
          <div><Title2>Welcome to CodeWorks</Title2><Text block size={300} style={{ opacity: .7 }}>A few steps to set it up for you</Text></div>
        </div>
        {at >= 0 && (
          <ol aria-label="Setup steps" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', margin: 0, padding: 0, listStyle: 'none', fontSize: 13 }}>
            {steps.map((s, i) => {
              // A skipped Claude sign-in is not a tick: that would read as signed in.
              const skipped = s.stage === 'claude' && i < at && claudeSkipped === true;
              return (
                <li key={s.stage} aria-current={i === at ? 'step' : undefined} data-skipped={skipped ? '' : undefined}
                  title={skipped ? 'Skipped. You can sign in later in Settings › Sign in to Claude.' : undefined}
                  style={{ opacity: i === at ? 1 : .6, fontWeight: i === at ? 600 : 400 }}>
                  {i + 1}. {s.label}{skipped ? ' – skipped (sign in later in Settings)' : i < at ? ' ✓' : ''}
                </li>
              );
            })}
          </ol>
        )}
        {body}
        {error && <MessageBar intent="error"><MessageBarBody>{error}</MessageBarBody></MessageBar>}
        {/* The open-source parts' licences ask for their notices to go with the software (server/src/routes/notices.ts). */}
        <Text size={200} style={{ opacity: .7 }}>
          CodeWorks is built with open-source software: <Link href="/third-party-notices.txt" target="_blank" rel="noreferrer noopener" data-testid="welcome-notices">Third-party notices</Link>
        </Text>
      </Card>
    </FluentProvider>
  );
}

type StepProps = { busy: boolean; run: (fn: () => Promise<void>) => Promise<void> };

function TempLogin({ busy, run, onNext }: StepProps & { onNext: () => void }) {
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  return (
    <form style={{ display: 'grid', gap: 14 }} onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await api<{ csrf: string }>('/api/setup/welcome', { body: { user, password } }); signedIn(r.csrf); onNext(); }); }}>
      <Title3>Step 1: your temporary login</Title3>
      <Text>Type the user name and temporary password you were given. They work once, for 72 hours.</Text>
      <Field label="User name" size="large"><Input size="large" value={user} onChange={(_, d) => setUser(d.value)} autoFocus autoComplete="username" /></Field>
      <Field label="Temporary password" size="large"><Input type="password" size="large" value={password} onChange={(_, d) => setPassword(d.value)} autoComplete="one-time-code" /></Field>
      <Button appearance="primary" size="large" type="submit" disabled={!user || !password || busy}>{busy ? 'Checking…' : 'Next'}</Button>
    </form>
  );
}

function OwnPassword({ busy, run, onNext }: StepProps & { onNext: () => void }) {
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const problem = next && next.length < MIN_PASSWORD ? `At least ${MIN_PASSWORD} characters.` : again && again !== next ? "The two passwords don't match." : '';
  return (
    <form style={{ display: 'grid', gap: 14 }} onSubmit={(e) => { e.preventDefault(); if (!problem) void run(async () => { await api('/api/setup/password', { body: { next } }); onNext(); }); }}>
      <Title3>Step 2: pick your own password</Title3>
      <Text>This is the password you sign in to CodeWorks with from now on: at least {MIN_PASSWORD} characters. The temporary one stops working the moment you save it.</Text>
      <Field label="Your new password" size="large"><Input type="password" size="large" value={next} onChange={(_, d) => setNext(d.value)} autoFocus autoComplete="new-password" /></Field>
      <Field label="Type it again" size="large" validationMessage={problem || undefined}><Input type="password" size="large" value={again} onChange={(_, d) => setAgain(d.value)} autoComplete="new-password" /></Field>
      <Button appearance="primary" size="large" type="submit" disabled={!next || next !== again || !!problem || busy}>{busy ? 'Saving…' : 'Save my password'}</Button>
    </form>
  );
}

/** What GET /api/consent answers (server/src/features/consent/routes.ts). */
interface Consent { version: string; title: string | null; text: string; contact: string | null; sha256: string; facts: string[]; agreed: boolean }

/**
 * The school's notice (the Education feature Consent step): shown exactly as given, as plain text, with
 * CodeWorks' own short facts under it. Ticking "I have read this notice" and pressing I agree saves the agreement on the
 * server; "I do not agree" keeps the page here and says who to ask. It signs nobody in and sets no password.
 */
function ConsentStep({ busy, run, n, onNext }: StepProps & { n: number; onNext: () => void }) {
  const [c, setC] = useState<Consent | null>(null);
  const [problem, setProblem] = useState('');
  const [read, setRead] = useState(false);
  const [declined, setDeclined] = useState(false);
  useEffect(() => {
    api<Consent>('/api/consent').then(setC).catch((err) => setProblem(err instanceof ApiError ? err.message : UNREACHABLE));
  }, []);
  if (problem) return <MessageBar intent="error"><MessageBarBody data-testid="welcome-consent-problem">{problem}</MessageBarBody></MessageBar>;
  if (!c) return <Text>Loading…</Text>;
  const who = c.contact ?? 'the person who gave you this server';
  const agree = () => void run(async () => { await api('/api/consent/agree', { body: { version: c.version, sha256: c.sha256 } }); setC({ ...c, agreed: true }); });
  return (
    <div style={{ display: 'grid', gap: 14 }} data-testid="welcome-consent">
      <Title3>Step {n}: {c.title ?? 'Before you start'}</Title3>
      <Text>Read this notice from the people who gave you this server. It says what your teacher can see, the rules for using AI, and how long things are kept.</Text>
      <div tabIndex={0} role="document" aria-label="The notice" data-testid="welcome-consent-text"
        style={{ whiteSpace: 'pre-wrap', maxHeight: 280, overflow: 'auto', padding: 12, border: '1px solid var(--colorNeutralStroke1, #8888)', borderRadius: 4 }}>{c.text}</div>
      <Text size={200} style={{ opacity: .8 }}>From CodeWorks itself (not part of the notice, version {c.version}):</Text>
      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>{c.facts.map((f) => <li key={f}>{f}</li>)}</ul>
      {c.agreed ? (
        <>
          <MessageBar intent="success"><MessageBarBody data-testid="welcome-consent-agreed">
            You agreed to this notice. <Link href="/api/consent/record" download data-testid="welcome-consent-record">Download my record</Link> to keep it or send it to {who}.
          </MessageBarBody></MessageBar>
          <Button appearance="primary" size="large" disabled={busy} onClick={onNext}>Next</Button>
        </>
      ) : (
        <>
          {declined && (
            <MessageBar intent="warning"><MessageBarBody data-testid="welcome-consent-declined">
              You haven't agreed, so setup stops here and nothing is saved. If you have questions about the notice, ask {who}. You can come back and agree at any time.
            </MessageBarBody></MessageBar>
          )}
          <Checkbox checked={read} onChange={(_, d) => setRead(!!d.checked)} label="I have read this notice" />
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <Button appearance="primary" size="large" disabled={!read || busy} onClick={agree}>{busy ? 'Saving…' : 'I agree'}</Button>
            <Button size="large" disabled={busy} onClick={() => setDeclined(true)}>I do not agree</Button>
          </div>
        </>
      )}
    </div>
  );
}

function ClaudeStep({ busy, run, onNext, n = 3 }: StepProps & { onNext: (skipped: boolean) => void; n?: number }) {
  const c = useClaudeSignIn();
  const done = (skipped: boolean) => void run(async () => { await api('/api/setup/claude-done', { body: { skipped } }); onNext(skipped); });
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <Title3>Step {n}: sign in to Claude</Title3>
      <Text>CodeWorks runs Claude Code, which works with your own Claude account.</Text>
      {/* School sign-in path: a seat from a school or work counts; true whether or not that feature is on. */}
      <Text size={200} data-testid="welcome-claude-school">Your school or work gives you Claude (a Team or Enterprise seat)? That counts: sign in with the email they gave you, and Anthropic's page takes you on to their own sign-in if they use one.</Text>
      {c.status?.signedIn ? (
        <>
          <MessageBar intent="success"><MessageBarBody data-testid="welcome-claude-signed-in">{signedInText(c.status)}</MessageBarBody></MessageBar>
          <Button appearance="primary" size="large" disabled={busy} onClick={() => done(false)}>Next</Button>
        </>
      ) : !c.url ? (
        <Button appearance="primary" size="large" disabled={!!c.busy || busy} onClick={() => void c.start('claudeai')}>{c.busy === 'start' ? 'Starting…' : 'Sign in to Claude'}</Button>
      ) : (
        <form style={{ display: 'grid', gap: 12 }} onSubmit={(e) => { e.preventDefault(); if (c.code.trim() && !c.busy) void c.confirm(); }}>
          <Text>1. <Link href={c.url} target="_blank" rel="noopener noreferrer">Open the Claude sign-in page ↗</Link> (it opens in a new tab) and sign in with your Claude account.</Text>
          <Text>2. Copy the code it shows, paste it here, and press Confirm.</Text>
          <Field label="Code from the sign-in page" size="large"><Input size="large" value={c.code} onChange={(_, d) => c.setCode(d.value)} autoComplete="off" spellCheck={false} /></Field>
          <Button appearance="primary" size="large" type="submit" disabled={!c.code.trim() || !!c.busy}>{c.busy === 'code' ? 'Checking…' : 'Confirm'}</Button>
        </form>
      )}
      {c.error && <MessageBar intent="error"><MessageBarBody>{c.error}</MessageBarBody></MessageBar>}
      {!c.status?.signedIn && <Button appearance="subtle" disabled={busy} onClick={() => done(true)}>Do this later (Settings › Sign in to Claude)</Button>}
    </div>
  );
}

/** The setup login is gone after the password step: the owner's own password makes a new one (server routes/auth.ts). */
function SignInAgain({ busy, run, onBack }: StepProps & { onBack: () => void }) {
  const [password, setPassword] = useState('');
  return (
    <form style={{ display: 'grid', gap: 14 }} onSubmit={(e) => {
      e.preventDefault();
      void run(async () => {
        try {
          const r = await api<{ csrf: string }>('/api/login', { body: { password } });
          signedIn(r.csrf); onBack();
        } catch (err) {
          // Setup was started again meanwhile (a new temporary password): the page reloads into its first step.
          if (err instanceof ApiError && err.message === 'Setup not finished') { location.reload(); return; }
          throw err;
        }
      });
    }}>
      <Title3>Sign in to carry on</Title3>
      <Text>Your sign-in from the first step has ended. Type the password you picked in step 2 to carry on with setup.</Text>
      <Field label="Your password" size="large"><Input type="password" size="large" value={password} onChange={(_, d) => setPassword(d.value)} autoFocus autoComplete="current-password" /></Field>
      <Button appearance="primary" size="large" type="submit" disabled={!password || busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
    </form>
  );
}

function FirstName({ busy, run, onDone, n = 4 }: StepProps & { onDone: () => void; n?: number }) {
  const [name, setName] = useState('');
  const ok = /^\p{L}[\p{L} '.-]{0,39}$/u.test(name.trim());
  return (
    <form style={{ display: 'grid', gap: 14 }} onSubmit={(e) => { e.preventDefault(); if (ok) void run(async () => { const r = await api<{ owner: string }>('/api/setup/name', { body: { name: name.trim() } }); setOwner(r.owner); onDone(); }); }}>
      <Title3>Step {n}: your first name</Title3>
      <Text>CodeWorks and Claude use it when they talk to you.</Text>
      <Field label="First name" size="large"><Input size="large" value={name} maxLength={40} onChange={(_, d) => setName(d.value)} autoFocus autoComplete="given-name" /></Field>
      <Button appearance="primary" size="large" type="submit" disabled={!ok || busy}>{busy ? 'Finishing…' : 'Done'}</Button>
    </form>
  );
}
