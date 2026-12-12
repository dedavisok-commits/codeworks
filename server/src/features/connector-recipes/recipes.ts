/**
 * The connector recipes: a fixed, short, checked list that ships with CodeWorks. Nothing here is read from
 * a file the person or a session can change, fetched, or built at run time. A recipe holds NO secret: it names the secret
 * rows (a name only) that the person fills in themselves in the Add connector form.
 *
 * Pinning means different things (`pin.kind`): `version` = an exact package version, `digest` = a container image by its
 * content hash, `remote` = a web address whose code runs on the vendor's side and can change under the person (not pinned,
 * and the recipe says so). Upkeep: each recipe says when and against what it was checked; re-check it whenever the server
 * changes (the test in server/test/features/connector-recipes.test.ts fails if a stdio recipe is not exactly pinned).
 */

export interface RecipeBlank { id: string; label: string; example: string; /** Whole-value pattern the blank must match. */ pattern: string }
export interface RecipeSecret { kind: 'env' | 'header'; name: string; why: string }
export interface Recipe {
  id: string;
  title: string;
  summary: string;
  /** The suggested connector name in the form (the person may change it). */
  name: string;
  type: 'stdio' | 'http';
  /** stdio: the program and its arguments; `{blank}` markers may stand in arguments. */
  command?: string;
  args?: string[];
  /** http: the address; `{blank}` markers are filled from the blanks. */
  url?: string;
  blanks: RecipeBlank[];
  /** The secret rows the form starts with (names only, the value is typed by the person and never kept here). */
  secrets: RecipeSecret[];
  pin: { kind: 'version' | 'digest' | 'remote'; what: string };
  safeSettings: string[];
  stillCan: string[];
  doesNotStop: string[];
  /** What leaves this computer when it is used. */
  sendsOff: string;
  /** What must be on the computer first, or null. */
  needs: string | null;
  /** How it signs in, when not by a typed secret. */
  signIn: string | null;
  /** The measured cost per turn, or null with the reason it is not measured. Measured by hand with /context, never computed. */
  cost: { tokens: number | null; measuredOn: string | null; claudeCode: string | null; note: string };
  checked: { on: string; by: string; against: string[] };
  /** Where the person is told to read more. */
  docs: string;
}

const NOT_MEASURED = 'Not measured yet. A person has to run /context in a test session with this connector on and write the number here with its date.';
const CHECKED_BY = 'read against the server\'s own page, the package registry (npm) and the image registry (ghcr.io) on 2026-11-09';

export const RECIPES: readonly Recipe[] = [
  {
    id: 'context7',
    title: 'Context7: current library docs',
    summary: 'Looks up up-to-date documentation for a library you name. Runs a local program at one exact version.',
    name: 'context7',
    type: 'stdio',
    command: 'npx',
    args: ['-y', '@upstash/context7-mcp@4.6.0'],
    blanks: [],
    secrets: [],
    pin: { kind: 'version', what: '@upstash/context7-mcp 4.6.0 (an exact version, not "latest")' },
    safeSettings: ['An exact package version, so it does not change under you', 'No key needed (a free key only raises the rate limit; this recipe leaves it out)'],
    stillCan: ['Look up documentation for any library name it is asked about'],
    doesNotStop: [
      'The package is downloaded the first time it starts (npx), and its own code then runs on this computer.',
      'The top package is an exact version; the packages it depends on are picked when it first downloads and can be newer.',
    ],
    sendsOff: 'The library name and the question Claude asks are sent to Context7\'s service.',
    needs: 'Node.js (npx) on this computer.',
    signIn: null,
    cost: { tokens: null, measuredOn: null, claudeCode: null, note: NOT_MEASURED },
    checked: { on: '2026-11-09', by: CHECKED_BY, against: ['https://github.com/upstash/context7', 'npm registry: @upstash/context7-mcp 4.6.0'] },
    docs: 'https://github.com/upstash/context7',
  },
  {
    id: 'github-readonly',
    title: 'GitHub, read only',
    summary: 'Lets Claude read repositories, issues and pull requests. The server is started with its own read-only switch and only three groups of tools.',
    name: 'github',
    type: 'stdio',
    command: 'docker',
    args: [
      'run', '-i', '--rm', '-e', 'GITHUB_PERSONAL_ACCESS_TOKEN', '-e', 'GITHUB_READ_ONLY=1', '-e', 'GITHUB_TOOLSETS=repos,issues,pull_requests', '-e', 'GITHUB_LOCKDOWN_MODE=1',
      'ghcr.io/github/github-mcp-server@sha256:f6056fc10bfffcc8c81a6417a2e9ca12808647e8dd6049642a4feaadee0e0f8a',
    ],
    blanks: [],
    secrets: [{ kind: 'env', name: 'GITHUB_PERSONAL_ACCESS_TOKEN', why: 'Your GitHub token. Make it a fine-grained token limited to the repositories you want, with read-only permissions.' }],
    pin: { kind: 'digest', what: 'ghcr.io/github/github-mcp-server v2.1.0, by its content hash (sha256:f6056fc1...)' },
    safeSettings: ['GITHUB_READ_ONLY=1: write tools are skipped, even if asked for', 'GITHUB_TOOLSETS=repos,issues,pull_requests: only those groups of tools',
      'GITHUB_LOCKDOWN_MODE=1: text from public repositories by people without push access is withheld from some tools (a best-effort filter against injected instructions)', 'The image is named by its content hash, so a re-published tag cannot swap it'],
    stillCan: ['Read any repository, issue or pull request that your token can read, including private ones'],
    doesNotStop: [
      'Read-only is the server\'s own switch. Your token still has whatever rights you gave it, and a token with write rights still exists on this computer.',
      'Text from issues and pull requests enters Claude\'s context, and anyone can write that text. Lockdown mode is a best-effort filter, not a security boundary, and does not change what your token can reach.',
    ],
    sendsOff: 'Requests go to GitHub with your token. Issue and pull request text goes to Claude.',
    needs: 'Docker must be installed on this computer; check with docker --version.',
    signIn: null,
    cost: { tokens: null, measuredOn: null, claudeCode: null, note: NOT_MEASURED },
    checked: { on: '2026-11-09', by: CHECKED_BY, against: ['https://github.com/github/github-mcp-server (README at v2.1.0)', 'ghcr.io image manifest for v2.1.0'] },
    docs: 'https://github.com/github/github-mcp-server',
  },
  {
    id: 'sentry',
    title: 'Sentry, scoped to one project',
    summary: 'Lets Claude read the errors of one Sentry organization and project. A remote server: nothing runs on this computer.',
    name: 'sentry',
    type: 'http',
    url: 'https://mcp.sentry.dev/mcp/{org}/{project}',
    blanks: [
      { id: 'org', label: 'Organization slug', example: 'my-team', pattern: '[a-z0-9][a-z0-9_-]{0,63}' },
      { id: 'project', label: 'Project slug', example: 'my-app', pattern: '[a-z0-9][a-z0-9_-]{0,63}' },
    ],
    secrets: [],
    pin: { kind: 'remote', what: 'Not pinned: the code runs on Sentry\'s side and can change without you knowing.' },
    safeSettings: ['The address names one organization and one project, so the connector is limited to them'],
    stillCan: ['Read that project\'s issues and events, which can hold user details and stack traces'],
    doesNotStop: [
      'Its tools can change things in Sentry, not only read. The address scope limits which organization and project, it does not make the connector read-only.',
      'The page names no read-only option. What it can change is up to Sentry and your sign-in.',
    ],
    sendsOff: 'Questions go to Sentry\'s service, and error text comes back to Claude.',
    needs: null,
    signIn: 'You sign in to Sentry (OAuth) from a Claude session the first time it is used. CodeWorks never stores that login.',
    cost: { tokens: null, measuredOn: null, claudeCode: null, note: NOT_MEASURED },
    checked: { on: '2026-11-09', by: CHECKED_BY, against: ['https://mcp.sentry.dev/'] },
    docs: 'https://mcp.sentry.dev/',
  },
];

export const recipeById = (id: unknown): Recipe | undefined => (typeof id === 'string' ? RECIPES.find((r) => r.id === id) : undefined);
