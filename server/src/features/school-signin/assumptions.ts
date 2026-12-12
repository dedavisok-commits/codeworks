/**
 * School sign-in path: what this first version takes for granted, in one place, because the two answers
 * it waits on are not in yet (the school's answers to its questions; Anthropic's written answer). When an answer
 * comes, change it here; the code reads only this constant. Each line is written down in the Help topic
 * (web/src/help/topics/school-signin.md, "Assumptions") and the pending note.
 *
 * The most careful reading was taken every time: add a sign-in choice Claude Code already has, never take one away, never
 * narrow who may sign in, and never touch the door in front of the server.
 */
export const SCHOOL_SIGNIN_ASSUMPTIONS = Object.freeze({
  /** Offer the Anthropic Console account as a second choice on the Settings card (`claude auth login --console`). Adding
   *  a sign-in method Claude Code itself has fits Anthropic's terms (no method removed or restricted). */
  consoleChoice: true,
  /** Never pass `--sso`: a Team or Enterprise seat reaches the school's single sign-on from Anthropic's own page after the
   *  email is typed, so forcing it is not needed, and how it behaves for a school is not verified. */
  forceSso: false,
  /** Never pass `--email`: it would be typed text sent to a program; the person types the email on Anthropic's page. */
  emailPrefill: false,
  /** Never write managed settings that limit sign-ins (`forceLoginMethod`, `forceLoginOrgUUID`): whether Anthropic counts
   *  them as restricting a sign-in method is an open question for Anthropic, so they are left alone. */
  writesLoginSettings: false,
  /** The door is unchanged: a rented server's Cloudflare Access gate still lets in one exact email, signed in with Google,
   *  and the server still checks that one email. A school's own sign-in at the gate waits on the school's IT. */
  gateUnchanged: true,
});
