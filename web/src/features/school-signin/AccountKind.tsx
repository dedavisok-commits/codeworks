import { openHelp } from '../../help/open';

/** The two sign-ins the server may start (server/src/services/claudeLogin.ts LOGIN_ARGS): a fixed list, never free text. */
export type LoginMode = 'claudeai' | 'console';

/** Words for each kind, on the card and in its steps. */
export const KIND_TEXT: Record<LoginMode, { label: string; page: string; account: string }> = {
  claudeai: { label: 'Claude account (Pro, Max, Team or Enterprise, including one your school gives you)', page: 'Open the Claude sign-in page ↗', account: 'your Claude account' },
  console: { label: 'Anthropic Console account', page: 'Open the Anthropic Console sign-in page ↗', account: 'your Anthropic Console account' },
};

/**
 * School sign-in path: the choice of account kind on Settings › Sign in to Claude, drawn by
 * web/src/panels/Settings/ClaudeSignIn.tsx only while this feature is on. Picking one changes only which of the two fixed
 * sign-ins the button starts; the person still signs in on Anthropic's own page. Help: school-signin.
 */
export default function AccountKind({ value, onChange, disabled }: { value: LoginMode; onChange: (m: LoginMode) => void; disabled?: boolean }) {
  return (
    <fieldset className="set-row" style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 4 }} data-testid="school-signin-kind">
      <legend className="lbl" style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>Account kind</legend>
      {(Object.keys(KIND_TEXT) as LoginMode[]).map((m) => (
        <label key={m} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
          <input type="radio" name="school-signin-kind" value={m} checked={value === m} disabled={disabled} onChange={() => onChange(m)} />
          {KIND_TEXT[m].label}
        </label>
      ))}
      <div style={{ fontSize: 12, opacity: 0.8 }}>
        Your school or work gives you Claude? Pick Claude account and sign in with the email they gave you.{' '}
        <button type="button" className="btn sm" onClick={() => openHelp('school-signin')} data-testid="school-signin-help">How to sign in with a school account</button>
      </div>
    </fieldset>
  );
}
