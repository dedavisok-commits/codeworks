import fs from 'node:fs';
import path from 'node:path';

/**
 * A pretend `claude` for the Sign in to Claude tests (services/claudeLogin.ts), behaving as Claude Code 2.1.311 does:
 * `auth login --claudeai` prints the sign-in address, waits for a code on standard input, exits 0 for GOOD_CODE and 1
 * with "Login failed: That code wasn't accepted" otherwise; `auth status --json` says who is signed in; `auth logout`.
 * Its state is a file beside it. Never the real Claude Code, never a real login.
 */
export const GOOD_CODE = 'good-code#state123';
export const SIGN_IN_URL = 'https://claude.com/cai/oauth/authorize?code=true&client_id=test&state=abc';

export function fakeClaude(dir: string, opts: { noUrl?: boolean } = {}): { bin: string; state: string; signedIn(v: boolean): void } {
  fs.mkdirSync(dir, { recursive: true });
  const state = path.join(dir, 'state.json');
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(state, JSON.stringify({ loggedIn: false }));
  fs.writeFileSync(bin, `#!/usr/bin/env node
const fs = require('fs');
const state = ${JSON.stringify(state)};
const [a, b] = process.argv.slice(2);
if (a === 'auth' && b === 'status') {
  const s = JSON.parse(fs.readFileSync(state, 'utf8'));
  const out = s.loggedIn ? { loggedIn: true, authMethod: 'claude.ai', email: 'sam@example.com', subscriptionType: 'max', orgId: 'secret-org' } : { loggedIn: false };
  process.stdout.write(JSON.stringify(out));
  process.exit(s.loggedIn ? 0 : 1);
}
if (a === 'auth' && b === 'logout') { fs.writeFileSync(state, JSON.stringify({ loggedIn: false })); process.exit(0); }
if (a === 'auth' && b === 'login') {
  fs.writeFileSync(state + '.env', JSON.stringify({ BROWSER: process.env.BROWSER, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR ?? null, args: process.argv.slice(2) }));
  ${opts.noUrl ? "process.stdout.write('Something else went wrong\\n'); process.exit(1);" : ''}
  process.stdout.write('Opening browser to sign in…\\nIf the browser didn\\'t open, visit: ${SIGN_IN_URL}\\n\\nPaste code here if prompted > ');
  let buf = '';
  process.stdin.on('data', (d) => {
    buf += d;
    if (!buf.includes('\\n')) return;
    const code = buf.split('\\n')[0];
    if (code === ${JSON.stringify(GOOD_CODE)}) { fs.writeFileSync(state, JSON.stringify({ loggedIn: true })); process.stdout.write('Login successful\\n'); process.exit(0); }
    process.stderr.write("Login failed: That code wasn't accepted. Please try again.\\n");
    process.exit(1);
  });
  return;
}
process.exit(2);
`, { mode: 0o755 });
  return { bin, state, signedIn: (v) => fs.writeFileSync(state, JSON.stringify({ loggedIn: v })) };
}
