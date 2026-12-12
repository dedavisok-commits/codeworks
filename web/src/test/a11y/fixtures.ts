import type { SessionView, ProjectInfo } from '../../lib/types';
import type { MonacoDiffEditor, SlotName, SlotProps } from '../../features/types';

/** A stand-in for Monaco's diff editor (slot changes.diff): two sides of a few lines, events that never fire. */
export function fakeDiffEditor(original = 'a\nb\n', modified = 'a\nc\n'): MonacoDiffEditor {
  const side = (text: string) => {
    const lines = text.split('\n');
    const off = { dispose: () => undefined };
    return {
      getModel: () => ({ getLineCount: () => lines.length, getLineContent: (n: number) => lines[n - 1] ?? '' }),
      createDecorationsCollection: () => ({ set: () => undefined, clear: () => undefined }),
      onMouseMove: () => off, onMouseLeave: () => off, onMouseDown: () => off,
      revealLineInCenter: () => undefined,
    };
  };
  const o = side(original), m = side(modified);
  return { getOriginalEditor: () => o, getModifiedEditor: () => m } as unknown as MonacoDiffEditor;
}

/** The one session and project every check draws a window with. */
export const PROJECT_PATH = '/srv/www/test';
export const PROJECTS = [{ name: 'test', path: PROJECT_PATH, root: '/srv/www' }] as ProjectInfo[];
export const SESSION = { id: 'S1', tmux: 'cw-test-1', name: 'alpha', project: 'test', cwd: PROJECT_PATH, status: 'idle', since: 1, activity: '', subagents: [], tasks: [], startedAt: 1, lastEventAt: 1, source: 'codeworks' } as unknown as SessionView;

/** The server's answers the windows ask for, small and fixed. Anything not listed is an empty object. */
export function answer(path: string): unknown {
  const p = path.split('?')[0];
  if (p.endsWith('/todo')) return {};
  if (p === '/api/tokens') return { project: { input: 1, cacheWrite: 0, cacheRead: 0, output: 2, total: 3, messages: 1 }, session: { input: 1, cacheWrite: 0, cacheRead: 0, output: 2, total: 3, messages: 1 }, last24h: 3, sessions: 1, firstAt: 0, computedAt: 0 };
  if (p === '/api/files/tree') return { entries: [] };
  if (p === '/api/git/branches') return { current: 'main', branches: [] };
  if (p === '/api/git/status') return { repo: true, branch: 'main', ahead: 0, behind: 0, files: [] };
  if (p === '/api/commands') return { commands: [{ name: '/compact', description: 'Compact the conversation', source: 'built-in' }] };
  if (p === '/api/clients/keys') { const k = { present: true }; return { digitalocean: k, cloudflare: k, tailscale: k }; }
  if (p === '/api/clients') return { clients: [] };
  if (p === '/api/clients/rollout') return { package: null, plan: [], run: null };
  if (p === '/api/clients/images') return { images: [] };
  if (p === '/api/clients/tools') return { tools: [] };
  // The Teacher board (home only): one class with one made-up student, so the table, its buttons and the notice draw.
  // Watch links (home only): no guest door, one past link, and a preview with one question and answer, so every part draws.
  if (p === '/api/watch-link') return { door: false, why: 'This server has no guest door yet.', about: ['A watcher would see only the conversation, masked.'], links: [{ id: 'a'.repeat(16), sessionId: 'S1', email: 'ta@example.org', createdAt: 1, expiresAt: 2, endedAt: 2, endedWhy: 'expired' }], limits: { minutes: { min: 5, max: 120, default: 30 } } };
  if (p === '/api/watch-link/preview') return { view: { banner: 'Watching: read only.', messages: [{ role: 'user', text: 'why does it fail', at: 1 }, { role: 'assistant', text: 'A typo.', at: 2 }], hidden: 1 } };
  if (p === '/api/teacher-board') return { classes: [{ label: 'CS 101', rows: [{ name: 'Sam Lee', madeAt: 1, addedAt: 2, codeworks: '2.4.0', sessions: 2, working: 1, waiting: 1, idle: 0, lastActivityAt: 1, stuck: ['quiet'], tests: 'passed' }] }], about: ['A hint, never a grade.'], keepDays: 14, limits: { fileMax: 8192, classMax: 40 } };
  if (p === '/api/clients/classes') return { classes: [] };
  if (p === '/api/class-policy') return {
    rules: { sandbox: true, domains: { on: true, list: ['github.com'] }, models: { on: false, list: [] } },
    bundle: '{\n  "prependPlugins": []\n}\n', bundleProblem: null, bridgeFix: '{"prependPlugins":[]}', anthropicAnswer: 'unanswered',
    later: [{ id: 'fuel', label: 'Fuel caps', why: 'Not a Claude Code setting.' }], starterDomains: ['github.com'], models: ['opus', 'sonnet', 'haiku'],
    servers: [{ id: 'ada', hostname: 'ada.example.test', name: 'Ada Byron', status: 'live', eligible: true, hasLastGood: false }],
    log: [{ at: 1, action: 'send', id: 'ada', ok: true }],
  };
  if (p === '/api/boards') return { boards: [] };
  // The Usage ledger (a feature of its own): a week with tokens, a skill and edits, so each part of its Home card draws.
  // The Portfolio board (a feature of its own): a project with a plan and a quiet one, so the table, the flag and the buttons draw.
  if (p === '/api/portfolio') return { rows: [{ name: 'test', path: PROJECT_PATH, phase: 'Build', openSteps: 3, planned: 1, building: 1, boardNote: null, lastCommit: 1, lastActivity: 2, weekTokens: 1200, sessions: 1, quiet: false }, { name: 'old', path: '/srv/old', phase: null, openSteps: null, planned: null, building: null, boardNote: 'none', lastCommit: null, lastActivity: 1, weekTokens: 0, sessions: 0, quiet: true }], leftOut: 1, quietDays: 14, at: 3, note: 'Read from each project\'s own files.' };
  if (p === '/api/usage-ledger') return { days: 7, sinceDay: '2026-11-03', firstDay: '2026-11-03', sessions: 1, newTokens: 200, input: 100, output: 40, cacheCreation: 60, cacheRead: 900, cacheHit: 85, byProject: [{ name: PROJECT_PATH, tokens: 200, share: 100 }], bySession: [{ name: 'S1', sessionId: 'S1', project: PROJECT_PATH, tokens: 200, share: 100 }], byModel: [{ name: 'model-a', tokens: 200, share: 100 }], skills: [{ name: 'code-review', plugin: '', count: 2 }], edits: { accept: 3, reject: 1, byTool: [{ name: 'Edit', accept: 3, reject: 1 }] } };
  if (p === '/api/fuel-forecast') return { now: 1, accounts: [{ id: '1', name: 'Main', forecast: { show: true, fromMin: 25, toMin: 60, percent: 70, resetsAt: 4_000_000_000_000, readingAt: 1, widened: false, rates: [] }, how: ['Worked out from 3 readings.'], shares: [{ sessionId: 's1', project: 'demo', share: 0.6, tokens: 100, waiting: 2 }], note: 'An estimate.' }] };
  if (p === '/api/dep-updates') return { project: PROJECT_PATH, watched: true, checkedAt: 1_700_000_000_000, notes: ['Where there is no lock file, "now" is the lowest version the range allows.'], unchecked: [{ ecosystem: 'npm', name: 'left-pad', why: 'could not check: the registry could not be reached' }], applying: null, sessions: [{ id: 'S1', name: 'alpha' }], rows: [{ key: 'npm:lodash', token: 't1', ecosystem: 'npm', name: 'lodash', current: '4.17.0', latest: '5.0.0', step: 'major', dev: false, from: 'lock', advisories: ['GHSA-1'], state: 'new' }, { key: 'npm:vitest', token: 't2', ecosystem: 'npm', name: 'vitest', current: '1.0.0', latest: '1.1.0', step: 'minor', dev: true, from: 'range', advisories: [], state: 'planned' }] };
  if (p === '/api/security-scan/status') return { project: PROJECT_PATH, name: 'test', plugin: true, git: { repo: true, branch: 'work', base: 'main', ahead: 2, dirty: 0 }, usage: { fiveHourPercent: 35, weekPercent: 10, fuel: null }, last: { at: 1_700_000_000_000, scope: 'changes', effort: 'low', sessionId: 'S1', running: true, folder: null, readAt: null, count: null }, reports: ['CLAUDE-SECURITY-20261109-1200'], sessions: [{ id: 'S1', name: 'alpha' }] };
  if (p === '/api/security-lane/weekly') return { project: PROJECT_PATH, available: true, git: true, on: false, paused: false, pausedWhy: null, nextAt: null, last: null, preview: { schedule: 'weekly on sunday at 3am', model: 'sonnet', mode: 'plan', tokenCap: 5_000_000, sends: 'This is a scheduled run.\n\nRun the review.', approval: 'a1', next: [4_000_000_000_000], warnings: ['The Hard fuel stop is off, so it will not pause a run.'] } };
  if (p === '/api/repeats') return { jobs: [{ id: 'r1', project: PROJECT_PATH, name: 'Weekly check', schedule: 'weekdays at 6am', cron: '0 6 * * 1-5', text: 'Check for security updates and report.', model: 'sonnet', mode: 'manual', account: '1', tokenCap: 10_000_000, maxAccountPercent: 50, maxWeekPercent: 90, paused: false, addedAt: 1, nextAt: 4_000_000_000_000, runs: [{ at: 1, status: 'done', tokens: 120_000, endedAt: 2 }], sends: 'This is a scheduled run.\n\nCheck for security updates and report.', next: [4_000_000_000_000] }], models: ['opus', 'sonnet', 'haiku'], modes: ['manual', 'acceptEdits', 'plan'], maxPerProject: 5, maxJobs: 20, minIntervalMinutes: 60, maxText: 8000, minCap: 100_000, maxCap: 50_000_000, defaultCap: 10_000_000, defaultAccountPercent: 50, defaultWeekPercent: 90 };
  if (p === '/api/fuel-stop') return { accounts: [{ id: '1', name: 'Main', ceiling: 90, liftedUntil: null, standing: { state: 'over', kind: 'account', account: '1', ceiling: 90, used: 92, resetsAt: 4_000_000_000_000, readingAt: 1, windowEnded: false, noBaseline: false }, text: 'Over.' }], session: null, paused: [], defaultCeiling: 90 };
  if (p === '/api/package-check') return { holds: [{ id: 'p1', sessionId: 'S1', project: 'test', command: 'npm install x', shown: 'npm install x', hash: 'a'.repeat(64), classes: [{ id: 'new-package', label: 'Adding a package' }], reasons: ['x (npm): NOT FOUND.'], word: 'new-package', at: 1, until: 4_000_000_000_000, state: 'waiting', point: { state: 'none', note: 'No point.' } }], classes: [], waitMinutes: 20 };
  if (p === '/api/package-check/approved') return { approved: 0 };
  if (p === '/api/risk-approvals') return { holds: [{ id: 'h1', sessionId: 'S1', project: 'test', command: 'git push -f origin main', hash: 'c'.repeat(64), shown: 'git push -f origin main', classes: [{ id: 'force-push', label: 'Force-pushing' }], word: 'force-push', at: 1, until: 4_000_000_000_000, state: 'waiting', point: { state: 'taken', id: '1', note: 'A restore point of the project was taken just now.' } }], classes: [], waitMinutes: 20 };
  if (p === '/api/recovery') return { rows: [{ id: 'L1', label: 'alpha', project: 'test', folder: PROJECT_PATH, lastActiveAt: 1, lostAt: 2, was: 'working', bytes: 2_000_000, tokens: 90_000, account: '1', helper: false, noConversation: false, folderBusy: ['beta'] }], bootAt: 1, cause: 'reboot', usage: [{ id: '1', name: 'Main', window: '5-hour', percent: 40 }], totalTokens: 90_000, counted: 1, gapSeconds: 15, batch: null };
  if (p === '/api/park') return { counts: { ask: 1, leave: 1 }, picked: { ask: [{ id: 'P1', label: 'alpha', project: 'test', folder: PROJECT_PATH, status: 'working', repo: true, changed: 3, commit: true, commitWhy: null, mates: [] }], leave: [{ id: 'P2', label: 'beta', project: 'test', why: 'needs-you', text: 'It is waiting for your answer.' }] }, state: { at: 1, slow: ['P3'], returning: false, rows: { P3: { id: 'P3', label: 'gamma', project: 'test', folder: PROJECT_PATH, state: 'waiting', file: '/x/park-p3.md', commitBranch: null, addedAt: 1 }, P4: { id: 'P4', label: 'delta', project: 'test', folder: PROJECT_PATH, state: 'parked', file: '/x/park-p4.md', commitBranch: 'park/p4', found: { bytes: 2048, at: 5 }, addedAt: 1 } } }, gapSeconds: 10 };
  if (p === '/api/sleep') return { settings: { auto: false, idleMinutes: 30, memoryUnderPercent: null }, asleep: [], pinned: [], waitingToWake: [], wakeCost: 'Waking re-reads the whole conversation once.' };
  // Backups (a feature of its own): set up, a backup late and a drill failed, so its card parts and its top-bar alert draw.
  if (p === '/api/backups') return { restic: true, repository: '/mnt/backup/cw', setUp: true, confirmed: true, bucketKey: false, busy: null, lastBackup: { at: 1, ok: true }, lastGood: { at: 1, ok: true }, lastDrill: { at: 2, ok: false, why: 'The copy lists 3 files but 2 came back.' }, lastGoodDrill: null, late: true, due: 1, projects: [{ name: 'test', path: PROJECT_PATH, chosen: true }], left: [] };
  // Data and retention (a feature of its own): a plan for the test project, so its Delete project list draws.
  if (p === '/api/retention/erase-preview') return { project: { name: 'test', path: PROJECT_PATH }, blocked: [], records: [{ id: 'core:events', label: 'Activity events', count: 3 }], folder: { path: PROJECT_PATH, removable: true, files: 2, bytes: 10, git: null }, notRemoved: ['Backups.'], token: 't' };
  if (p === '/api/retention') return { now: { eventsDays: 30, errorsDays: 30, clipboardKeep: 50, restoreHours: 48 }, defaults: { eventsDays: 30, errorsDays: 30, clipboardKeep: 50, restoreHours: 48 }, limits: {}, oldest: { events: 1, errors: null, clipboard: null } };
  // Fleet search (a feature of its own): one step found and two in hidden sessions, so its result list draws.
  if (p === '/api/fleet-search') return { hits: [{ eventId: 7, at: 1, session: 'S1', sessionName: 'alpha', project: PROJECT_PATH, folder: PROJECT_PATH, kind: 'command', tool: 'Bash', label: 'Running: npm test', failed: false }], hidden: 2, more: false, days: 30, indexing: { indexedTo: 5, latest: 5 } };
  if (p === '/api/role-presets') return { role: 'guide', firstProject: false, roles: [{ id: 'guide', label: 'Guide me', summary: 'A short window list.', windows: ['conversation', 'terminal'], layout: 'guide' }, { id: 'all', label: 'Show me everything', summary: 'Every window.', windows: null, layout: null }] };
  if (p === '/api/connector-recipes') return { recipes: [{ id: 'context7', title: 'Context7', summary: 'Docs lookup.', name: 'context7', type: 'stdio', blanks: [], secrets: [], pin: { kind: 'version', what: 'an exact version' }, safeSettings: ['Pinned'], stillCan: ['Look things up'], doesNotStop: ['It downloads once'], sendsOff: 'Questions go to the service.', needs: null, signIn: null, cost: { tokens: null, measuredOn: null, claudeCode: null, note: 'Not measured yet.' }, checked: { on: '2026-11-09', by: 'a test', against: [] }, docs: 'https://example.invalid/', suggestDeny: null }] };
  // Course kit (a feature of its own): a project made from a course, so its Assignment tab and Hand in list draw.
  if (p === '/api/course-kit/project') return { course: { schema: 1, source: 'https://example.invalid/course', commit: 'c'.repeat(40), courseName: 'Intro', courseVersion: '1', id: 'hello', assignment: { title: 'Hello', due: 'Friday', points: 10, level: null, permissionMode: 'default' }, digest: 'd'.repeat(64), at: 1, files: {}, skills: false }, words: 'Result as run on your server.', handIns: [{ name: 'hello-20261101.zip', bytes: 2048, at: 1 }] };
  // Skill lab (course kit): one packet in the teacher's inbox, so the Mark card draws.
  if (p === '/api/course-kit/lab/mark/sets') return { sets: [{ course: 'Intro', assignment: 'write-a-skill', cases: 2 }] };
  if (p === '/api/course-kit/lab/mark/packets') return { packets: [{ id: '0123456789abcdef', label: 'student-one.zip', at: 1, bytes: 2048, course: 'Intro', assignment: 'write-a-skill', title: 'Write a skill', skills: ['my-skill/SKILL.md'], problems: [], studentReport: { mode: 'full', overallScore: 0.8, meanDelta: 0.3, note: 'Run on the student\'s own server.' }, marks: [] }], running: null, held: true };
  // Autograding (a feature of its own): approved tests with one finished run, so its Grade tab draws the tests, the score and the file section.
  if (p === '/api/autograding') return { project: PROJECT_PATH, sandbox: true, file: { path: 'grading.json', exists: true, tooBig: false, hash: 'a'.repeat(64), problem: null, outOf: 5, warnings: [], tests: [{ title: 'It runs', kind: 'command', command: 'sh tests/check.sh', timeout: 10, points: 5 }] }, approved: { at: 1, hash: 'a'.repeat(64), outOf: 5, tests: 1 }, differs: false, deps: { files: ['tests/check.sh'], changed: [], hash: 'd'.repeat(64) }, running: null, runs: [{ id: 'r1', at: 1, endedAt: 2, source: 'manual', state: 'complete', score: 5, outOf: 5, tests: [{ title: 'It runs', points: 5, earned: 5, state: 'passed', reason: '', detail: '', durationMs: 5 }], commit: 'c'.repeat(40), dirty: false, gradingHash: 'a'.repeat(64), testsHash: 'd'.repeat(64), sandboxed: true, warnings: [], resultHash: 'h'.repeat(64) }], timer: { on: false, minutes: 15, min: 5, max: 1440 }, name: '', words: 'As run on your server. This is a practice score, not a grade.', assignment: null, warnings: [] };
  // LMS link (home only): one school and one waiting score, so its card draws.
  if (p === '/api/lms-link') return { off: true, why: 'There is no central server for the LMS link.', about: ['An LMS link would open a student\'s own CodeWorks from the school\'s course page.'], limits: {}, counts: { schools: 1, waiting: 1 }, schools: [{ id: 'aaaaaaaaaaaaaaaa', name: 'State U', issuer: 'https://lms.school.example', clientId: 'c', deploymentIds: ['d1'], keys: 1, addedAt: 1 }], waiting: [{ id: 'bbbbbbbbbbbbbbbb', schoolId: 'aaaaaaaaaaaaaaaa', lineItem: 'https://lms.school.example/li/1', userId: 'u1', scoreGiven: 8, scoreMaximum: 10, comment: null, state: 'waiting', createdAt: 1, preview: { url: 'https://lms.school.example/li/1/scores', contentType: 'application/vnd.ims.lis.v1.score+json', body: { scoreGiven: 8 } } }] };
  if (p === '/api/errors') return { items: [], projects: [], counts: { open: 0 } };
  if (p === '/api/mods/catalogue') return { rows: [], total: 0, sources: { community: { ok: true, count: 0, fetchedAt: 1 }, anthropic: { ok: true, count: 0, fetchedAt: 1 } } };
  if (p === '/api/mods/project') return { project: PROJECT_PATH, on: [], available: [], sessions: [], history: [], jobs: [] };
  if (p.startsWith('/api/mods/eval')) return { running: null, last: null };
  if (p === '/api/mods/languages') return { project: PROJECT_PATH, truncated: false, toolsDir: '/x', languages: [{ id: 'python', label: 'Python', files: 3, program: 'basedpyright-langserver', foundAt: null, pinned: 'absent', command: "npm install --ignore-scripts basedpyright@1.40.2", plugin: 'pyright-lsp', otherWay: '', blocked: null, memory: 'not measured' }] };
  if (p === '/api/mods/shelf') return { checkedOn: '2026-11-09', entries: [{ id: 'finance', rowId: 'shelf:finance', stack: 'Role packs: workflows for a job', name: 'finance', why: 'Month-end close.', pin: { repo: 'o/r', commit: 'a'.repeat(40), path: 'finance' }, checkedOn: '2026-11-09', kind: 'role', license: 'Apache-2.0', licenseChecked: '2026-11-09', note: 'Each session connects to the services it names. A draft for a qualified person to check, and it can be wrong.', installedKey: null, installing: false }] };
  if (p === '/api/mods/mine') return { mods: [], jobs: [] };
  if (p === '/api/notes') return { notes: [] };
  if (p === '/api/rules-compat') return { project: PROJECT_PATH, agents: { state: 'ok', text: 'Run the tests.', bytes: 14 }, claudeMd: { state: 'ok' }, imports: false, claudeFiles: [], loads: { reads: 'AGENTS.md', line: 'By default Claude reads AGENTS.md here.' }, trap: false, settingPresent: false };
  // Share: available, with one dev server and one live link, so its Preview button draws.
  if (p === '/api/share') return { available: true, why: '', ports: [{ port: 5173, title: '5173 · demo · Vite dev server' }], shares: [{ id: 'aaaaaaaaaaaa', port: 5173, what: 'Vite dev server', email: 'friend@example.com', minutes: 60, created: 1, endsAt: 1793600000000, state: 'live', url: 'https://brave-ocean.trycloudflare.com', endedAt: null, endReason: null, endWords: '', note: '' }], limits: { durations: [15, 60, 240], defaultMinutes: 60, maxActive: 3 } };
  if (p === '/api/preview-launch') return { project: PROJECT_PATH, state: 'ok', why: null, version: '0.0.1', entries: [{ name: 'web', argv: ['npm', 'run', 'dev'], command: 'npm run dev', cwd: '.', copy: 'cd x && npm run dev', port: 5173, url: null, autoPort: true, envNames: [], ignored: [], problem: null }] };
  if (p === '/api/remember-this') return { project: PROJECT_PATH, suggestions: [], moreHidden: 0, dismissedHidden: 0, coveredHidden: 0, min: 2, scanned: { sessions: 0, messages: 0 }, claudeMdLines: null, claudeMdState: 'missing', note: '' };
  if (p === '/api/rule-guard') return { project: PROJECT_PATH, installed: false, current: false, entryPresent: false, offHere: false, namesOnly: 'A guard reads the names in a call. It is a net against slips, not a wall.', max: 100, orphans: [], rules: [{ id: 'r1', text: 'Never force-push to main.', kind: 'bullet', line: 3, required: false, mark: 'advice', guard: null }] };
  if (p === '/api/helper-memory') return { project: PROJECT_PATH, folders: [], roots: [], limits: { lines: 200, bytes: 25600 }, holdDays: 30, note: 'No helper memory found.' };
  if (p === '/api/android') return { adb: { path: '/usr/bin/adb', ok: true, version: '1.0.41' }, mdns: true };
  if (p === '/api/android/emulators') return { emulators: [] };
  if (p === '/api/android/apps') return { apps: [] };
  if (p === '/api/android-flows') return { project: PROJECT_PATH, suffix: '.mobile.json', flows: [{ name: 'sign-in', file: 'flows/sign-in.mobile.json', bytes: 200, valid: true, problems: [], title: 'Sign in', app: 'com.example.app', steps: ['Open the app', 'Tap "Sign in"', 'See "Welcome"'], usesSecrets: [], running: false, last: { outcome: 'passed', endedAt: 1, failedStep: null, message: null } }] };
  if (p === '/api/android-flows/result') return { result: null, running: false };
  if (p === '/api/plan') {
    const notice = { loose: null, stray: null, other: [] };
    return { project: PROJECT_PATH, hash: 'h', links: {}, backup: null,
      ideas: { path: 'ideas.md', exists: true, hash: 'h', mine: [], suggested: [], notice },
      board: { path: 'board.md', exists: true, hash: 'h', milestones: [], planned: [], building: [], done: [], notice },
      requirements: { path: 'requirements.md', exists: true, hash: 'h', items: [], notice } };
  }
  if (p === '/api/done-gate' || p === '/api/done-gate/session') {
    // The Done gate (a feature of its own): approved, one failed check handed back to this session, so each of its parts draws.
    const spec = { test: 'npm test', lint: null, style: false, requirements: true, writable: false, tries: 3, minutes: 10 };
    return { project: PROJECT_PATH, enabled: true, approved: { spec, at: 1, testFiles: 2, deps: {} }, differs: false, deps: { files: ['package.json (scripts)'], changed: [], hash: 'c'.repeat(64), capped: false }, sandbox: true, running: null, warnings: [], log: [], testFiles: { now: 2, atApproval: 2 },
      file: { path: '.codeworks/plan/done.md', exists: true, text: 'test: npm test', tooBig: false, hash: 'a'.repeat(64), read: { spec, warnings: [], empty: false } },
      handBack: { at: 1, sessionId: 'S1', tries: 3, failing: ['Tests (npm test) failed, exit 1'], reportId: 'r1' },
      reports: [{ id: 'r1', at: 1, endedAt: 2, source: 'gate', sessionId: 'S1', state: 'failed', warnings: [], outcome: 'handed-back', checks: [{ id: 'test', label: 'Tests', by: 'codeworks', state: 'failed', command: 'npm test', exitCode: 1, detail: '1 failed' }] }] };
  }
  // Exam mode (a feature of its own): an exam on, so its top bar button and its New session line draw.
  if (p === '/api/exam-mode') return { exam: { until: Date.now() + 3_600_000, untilText: '11:30', startedAt: 1, mode: 'study', held: true, heldWhy: 'Exam mode is held for now.' } };
  // Is it me or the service? (a feature of its own): Anthropic's page reports a problem, so its line and its button draw.
  if (p === '/api/claude-status') return { kind: 'service', status: { state: 'problem', title: 'Elevated errors on Claude Code', since: 1, checkedAt: 2 } };
  // Workflows and goal (a feature of its own): one running workflow, a goal and a saved workflow, so every part of its section draws.
  if (p === '/api/workflows') return { session: 'S1', readable: true, asOf: 2, runs: [{ id: 'w1', name: 'audit all', status: 'running', description: 'Audit 400 files', since: 1 }], goal: { condition: 'every file audited', setAt: 1 }, goalNote: null, compat: 'newer', saved: { project: [{ file: 'audit.js', name: 'audit', description: 'Audits files' }], personal: [], note: null } };
  // Server health: one alert waits, so its top bar button draws.
  if (p === '/api/server-health/alerts') return { alerts: [{ key: 'server-health:disk-full:/', kind: 'disk', level: 'warn', text: 'The disk / is 91% full', detail: 'Free some space.', since: 1 }] };
  // The test bench (home only): a newer version listed and a check of the installed one, so its card and button draw.
  if (p === '/api/claude-bench') return {
    compat: { installed: '2.1.320', tested: '2.1.316', testedOn: '2026-11-01', expires: '2026-12-15', channel: 'stable', state: 'newer', expired: false, source: 'shipped' },
    latest: { stable: '2.1.318', latest: '2.1.321', checkedAt: 1 }, canRun: true, running: false,
    reports: [{ version: '2.1.320', at: 1, level: 1, passed: true, checks: [{ id: 'version', label: 'Reports its version', state: 'pass', required: true, detail: 'Claude Code 2.1.320.' }, { id: 'doctor', label: 'Its own health check', state: 'fail', required: false, detail: '`claude doctor` said: not signed in' }] }],
  };
  // Compatibility check (both editions): the installed one is newer than tested, so its top bar button draws.
  if (p === '/api/box-doctor') return { at: 1793600000000, notChecked: ['anything inside a project'], rows: [{ id: 'disk', title: 'Disk space', state: 'ok', what: 'Disks have room: / 40%.', fix: '' }, { id: 'tunnel', title: 'Cloudflare tunnel', state: 'na', what: 'This server has no tunnel service, so there is nothing to check.', fix: '' }] };
  if (p === '/api/watch-my-site') return { now: 1793600000000, limits: { sites: 20, jobs: 20 }, sites: [{ id: 'aaaaaaaaaaaa', name: 'Shop', url: 'https://example.com/', everyMin: 5, state: 'down', fails: 3, since: 1793599000000, lastCheck: 1793599900000, lastStatus: null, lastMs: 10, lastError: 'Could not connect (ECONNREFUSED)' }], jobs: [{ id: 'bbbbbbbbbbbb', name: 'Nightly backup', periodMin: 1440, graceMin: 144, lastBeat: null, late: true, lateSince: 1793599000000, dueAt: 1793599000000 }], log: [{ at: 1793599000000, what: 'site-down', text: 'Shop stopped answering' }] };
  if (p === '/api/watch-my-site/alerts') return { alerts: [{ key: 'watch-my-site:site:aaaaaaaaaaaa', kind: 'site', level: 'error', text: 'Shop is not answering', detail: 'It failed 3 checks in a row.', since: 1 }] };
  if (p === '/api/memory-headroom') return { at: 1, ok: true, totalMb: 4096, freeMb: 3000, swapPercent: 0, items: [{ what: 'browser', label: 'Chrome', verdict: 'ok', freeMb: 3000, needMb: 1000, sentence: null }] };
  if (p === '/api/claude-compat') return { installed: '2.1.320', tested: '2.1.316', testedOn: '2026-11-01', expires: '2026-12-15', channel: 'stable', state: 'newer', expired: false, source: 'shipped' };
  if (p.endsWith('/tools')) return { servers: [], skillsUsed: [], agentsUsed: [], workflows: 0, builtinUsed: [], transcriptFound: true, inventory: { skills: [], agents: [], plugins: [] } };
  if (p === '/api/box/status') return { openclaw: null, services: [] };
  if (p === '/api/db-restore') return { folder: PROJECT_PATH, enabled: true, own: false, databases: [{ id: 'shop', database: 'shop', login: { user: 'shop_rw', created: false, at: 1 } }], copies: { '1793600000000': [{ point: '1793600000000', db: 'shop', database: 'shop', at: 1793600000000, bytes: 2048, tables: { customers: 2, orders: 3 } }] }, busy: null };
  // Session mail (a feature of its own): one note sent, started refusing notes, so its strip and Status section draw.
  if (p.startsWith('/api/learning-dial/')) return { project: '/srv/projects/test', name: 'test', level: 'coach', label: 'Coach', words: 'Claude asks you questions and does not edit the files you name; you write them.', files: ['src/main.py'], source: 'project', from: null, setAt: 1, levels: [] };
  if (p === '/api/session-mail/list') return { inbound: 'refuse', automatic: false, messages: [{ id: 1, at: 1, fromSession: 'S1', fromName: 'alpha', fromProject: 'test', toSession: 'S2', toName: 'beta', toProject: 'other', line: 'Your API changed.', status: 'sent' }] };
  // The Handoff Desk (a feature of its own): one request waiting, with a session that can take it, so the window and its top bar button draw.
  if (p === '/api/handoff-desk/count') return { count: 1 };
  if (p === '/api/log-monitors/status') return { project: PROJECT_PATH, on: true };
  if (p === '/api/handoff-desk/list') return { now: 2, requests: [{ id: 'h1', from: { sessionId: 'S2', project: 'other', projectPath: '/srv/other' }, to: { project: 'test', projectPath: PROJECT_PATH }, title: 'Fix the header', prompt: 'Fix the header colour.', masked: false, addedAt: 1, expiresAt: 4_000_000_000_000, header: '[Handoff Desk h1]', fromRunning: true, sessions: [{ id: 'S1', name: 'alpha', tmux: 'cw-test-1', status: 'idle', lastEventAt: 1 }] }] };
  // The Finished-work queue (a feature of its own): one job waiting, with things CodeWorks could not see verified, so the window, Home's card and the top bar count draw.
  if (p === '/api/finished-work/count') return { count: 1, oldest: 1793590000000 };
  if (p === '/api/finished-work') return { now: 1793600000000, debt: 1, oldest: 1793590000000, reviewed: [], cards: [{ id: 1, sessionId: 'S1', label: 'cw-test-1', project: 'test', projectPath: PROJECT_PATH, copy: null, status: 'open', stored: 'open', parkedUntil: null, firstAt: 1793590000000, lastAt: 1793599000000, note: '', reviewedAt: null, session: { live: true, status: 'idle', cwd: PROJECT_PATH, tmux: 'cw-test-1' }, facts: { asked: 'Add the cart page.', reply: 'Done.', files: [{ path: 'src/cart.ts', edits: 2, at: 1793598000000 }], fileCount: 1, commits: [], turns: 2, lastEditAt: 1793598000000, lastCheckAt: null, failedChecks: [] }, line: '1 file changed, 2 turns', notVerified: ['No test or build ran in this job.'], uncommitted: 1 }] };
  if (p === '/api/database') return { folder: PROJECT_PATH, problems: [], canCreateLogin: false, declarations: [{ id: 'shop', engine: 'mariadb', database: 'shop', login: { user: 'shop_ro', created: false, at: 1 }, ready: true }] };
  if (p === '/api/database/tables') return { tables: [{ name: 'customers', type: 'table' }, { name: 'orders', type: 'table' }] };
  if (p.startsWith('/api/start-links/check')) return { ok: true };
  if (p === '/api/pull-requests/all') return { projects: [{ project: PROJECT_PATH, name: 'test', status: 'ok', branch: 'feat/cart', repo: 'o/r', pr: { number: 12, title: 'Add the cart', url: 'https://github.com/o/r/pull/12', state: 'OPEN', isDraft: false, reviewDecision: 'REVIEW_REQUIRED' }, counts: { passing: 2, failing: 1, pending: 0 }, failing: [{ name: 'test', workflow: 'CI', link: 'https://github.com/o/r/actions/runs/1' }], line: 'PR #12 · 1 check failing · review needed', at: 1 }] };
  if (p === '/api/pull-requests') return { project: PROJECT_PATH, enabled: true, state: { project: PROJECT_PATH, name: 'test', status: 'ok', branch: 'feat/cart', repo: 'o/r', pr: { number: 12, title: 'Add the cart', url: 'https://github.com/o/r/pull/12', state: 'OPEN', isDraft: false, reviewDecision: 'REVIEW_REQUIRED' }, counts: { passing: 2, failing: 1, pending: 0 }, failing: [{ name: 'test', workflow: 'CI', link: 'https://github.com/o/r/actions/runs/1' }], line: 'PR #12 · 1 check failing · review needed', at: 1 } };
  if (p === '/api/second-look/reviewers') return { sessions: ['S1'] };
  if (p === '/api/second-look/limits') return { maxDiffKb: 60, maxCommits: 20, maxFindings: 32 };
  if (p === '/api/second-look/reviews') return { reviews: [{ id: 'ab12cd34', status: 'reported', covers: 'your uncommitted changes: 2 files changed', commit: 'a'.repeat(40), session: 'S1', startedAt: 1, reportedAt: 2, summary: 'One real problem.', capped: false, endedWithoutReport: false, canSend: true, findings: [{ file: 'src/a.ts', line: 12, severity: 'high', category: 'bug', summary: 'Divides by zero on an empty cart', scenario: 'An empty cart crashes checkout.', state: 'open' }] }] };
  if (p === '/api/reset-starter') return { folder: PROJECT_PATH, enabled: true, starter: { id: '1', at: 1, text: 'The starter', changed: 2 }, allowed: true, aside: '.codeworks/reset', asideBytes: 2048 };
  if (p.startsWith('/api/history/')) return { messages: [], total: 0 };
  // Own-copy sessions: the folder can have a copy, and the project has one, with a changed file.
  if (p === '/api/own-copies/check') return { ok: true, project: PROJECT_PATH };
  if (p === '/api/own-copies') return { project: PROJECT_PATH, copies: [{ name: 'copy-1', path: `${PROJECT_PATH}/.worktrees/copy-1`, project: PROJECT_PATH, branch: 'cw/copy-1', base: 'a'.repeat(40), from: 'main', at: 1, exists: true, commits: 2, uncommitted: 1, sessions: [], projectSessions: [] }] };
  if (p === '/api/own-copies/compare') return { copy: {}, files: [{ path: 'a.txt', status: 'M' }, { path: 'b.txt', status: '?' }] };
  // Own site per copy: one copy with a site and its database, one without, a site whose copy is gone, and the .env list.
  if (p === '/api/lanes') return { project: PROJECT_PATH, clean: false, login: null, loginTarget: '`cw\\_lane\\_abc\\_%`.*', databases: [{ id: 'shop', database: 'shop', readWith: 'restore' }], settings: { portFrom: 7800, portTo: 7899, maxDbMb: 1024, maxLanes: 10 },
    copies: [{ copy: `${PROJECT_PATH}/.worktrees/copy-1`, name: 'copy-1', branch: 'cw/copy-1', lane: { copy: `${PROJECT_PATH}/.worktrees/copy-1`, name: 'copy-1', project: PROJECT_PATH, port: 7800, at: 1, listening: true, database: { id: 'shop', source: 'shop', name: 'cw_lane_abc_copy_1', structureOnly: false, state: 'ready', notes: ['Not InnoDB: logs (MyISAM).'] } } },
      { copy: `${PROJECT_PATH}/.worktrees/copy-2`, name: 'copy-2', branch: 'cw/copy-2', lane: null }],
    gone: [{ copy: '/gone/copy-3', name: 'copy-3', project: PROJECT_PATH, port: 7801, at: 1, listening: false }] };
  // Bake-off: one run with two lanes, one judged, and the remembered judge command.
  if (p === '/api/bake-off') return { project: PROJECT_PATH, judge: 'npm test', goNote: 'Put the word your rules ask for in the task.', bakeoffs: [{ id: 'abcdef012345', project: PROJECT_PATH, task: 'Add a cart', base: 'a'.repeat(40), judge: 'npm test', at: 1, judging: false,
    lanes: [{ copy: `${PROJECT_PATH}/.worktrees/bake-1`, name: 'bake-1', branch: 'cw/bake-1', sessionId: 'S1', tmux: 'cw-test-2', model: 'opus', effort: 'high', note: '', status: 'idle', exists: true, commits: 2, uncommitted: 0, files: 3, added: 40, removed: 2, tokens: 12000, tookMs: 600000, judge: { state: 'pass', exitCode: 0, timedOut: false, reading: 'tests passed', tail: '12 passed', durationMs: 3000, at: 2, command: 'npm test', sandboxed: true } },
      { copy: `${PROJECT_PATH}/.worktrees/bake-2`, name: 'bake-2', branch: 'cw/bake-2', sessionId: 'S2', tmux: 'cw-test-3', model: 'sonnet', effort: 'medium', note: 'simplest', status: 'working', exists: true, commits: 0, uncommitted: 1, files: 1, added: 3, removed: 0, tokens: null, tookMs: null }] }] };
  if (p === '/api/bake-off/preview') return { lanes: 2, stale: false, lines: ['The 5-hour window: 40% used.', '2 lanes draw these windows about 2 times as fast as one session doing the task.'], token: 't' };
  if (p === '/api/lanes/env') return { copy: `${PROJECT_PATH}/.worktrees/copy-1`, lane: 'cw_lane_abc_copy_1', files: [{ file: '.env', bytes: 120, inProject: true, inCopy: false, namesDatabase: true, keys: ['DB_DATABASE', 'DB_PASSWORD'] }] };
  return {};
}

/** What each slot hands its entries (features/types.ts SlotProps), for drawing an entry on its own. */
export const SLOT_PROPS: { [K in SlotName]: SlotProps[K] } = {
  'topbar.item': {},
  'home.projectRow': { project: PROJECTS[0] },
  'home.sessionRow': { session: { ...SESSION, ownCopy: { name: 'copy-1', path: `${PROJECT_PATH}/.worktrees/copy-1`, project: PROJECT_PATH, branch: 'cw/copy-1', base: 'a'.repeat(40) } } }, // in an own copy, so its mark draws
  'home.card': {},
  'connectors.start': { fill: () => undefined },
  'newSession.row': { project: PROJECT_PATH, folder: PROJECT_PATH, value: undefined, setValue: () => undefined, fill: () => undefined, coordinator: false },
  'newProject.row': { root: PROJECT_PATH.slice(0, PROJECT_PATH.lastIndexOf('/')), name: 'demo', value: undefined, setValue: () => undefined },
  'changes.tab': { cwd: PROJECT_PATH, session: SESSION },
  'changes.banner': { cwd: PROJECT_PATH, session: SESSION },
  'changes.diff': { cwd: PROJECT_PATH, session: SESSION, diff: { path: 'a.txt', staged: false, original: 'a\nb\n', modified: 'a\nc\n' }, editor: fakeDiffEditor() },
  'changes.commitAction': { cwd: PROJECT_PATH, session: SESSION, files: ['a.txt'] },
  'restore.section': { folder: PROJECT_PATH, seq: 1, reload: () => undefined },
  'restore.point': { folder: PROJECT_PATH, point: { id: '1793600000000', at: 1793600000000, reason: 'manual', text: 'Taken by hand' }, seq: 1, reload: () => undefined },
  'tools.section': { session: SESSION },
  'errors.button': { session: SESSION, project: PROJECT_PATH },
  'upnext.section': { session: SESSION, project: PROJECT_PATH },
  'rules.block': { session: SESSION, project: PROJECT_PATH },
  'mods.tab': { session: SESSION, project: PROJECT_PATH },
  'plan.tab': { session: SESSION, project: PROJECT_PATH },
  'status.section': { session: SESSION },
  'todo.section': { session: SESSION },
  'browser.button': { session: SESSION, win: 'w1' },
  'preview.button': { session: { ...SESSION, ownCopy: { name: 'copy-1', path: `${PROJECT_PATH}/.worktrees/copy-1`, project: PROJECT_PATH, branch: 'cw/copy-1', base: 'a'.repeat(40) } }, url: 'http://127.0.0.1:7900/' }, // in an own copy with its own site, so Own site per copy's button draws
  'devconsole.tab': { session: SESSION, project: PROJECT_PATH },
  'conversation.topCard': { session: SESSION },
  'conversation.answer': { session: SESSION, ask: { question: 'Which colour?', answer: 'Red', options: [{ label: 'Red' }, { label: 'Blue' }] } },
  'conversation.header': { session: SESSION },
  // A failed session, so a strip that speaks of a failure (Is it me or the service?) draws; asleep too, so Sleep's wake strip draws; a held handoff, so the handoff check's strip draws.
  'conversation.strip': { session: { ...SESSION, status: 'failed', asleep: { at: 1 }, handoff: { file: `${PROJECT_PATH}/.codeworks/handoff-1.md`, askedAt: Date.now(), writtenAt: Date.now(), mode: 'fresh', check: { mtime: 1, size: 9, at: 3, blocks: ['no next steps found'], warns: ['it names `a.ts`, which is not in the folder'] } } } },
  'interview.row': { project: PROJECT_PATH, idea: 'A parts screen', setIdea: () => undefined, value: undefined, setValue: () => undefined },
  'interview.finished': { session: SESSION, specPath: 'docs/specs/a-parts-screen.md' },
  'timeline.row': { session: SESSION, event: { id: 1, ts: 1, session_id: 'S1', project: 'test', agent: '', kind: 'note', summary: 'A moment', payload: null } },
  'worksheet.tab': { session: { ...SESSION, asleep: { at: 1 }, ownCopy: { name: 'copy-1', path: `${PROJECT_PATH}/.worktrees/copy-1`, project: PROJECT_PATH, branch: 'cw/copy-1', base: 'a'.repeat(40) } } }, // asleep and in an own copy, so Sleep's and Own copies' marks draw
  'settings.card': { value: {}, save: async () => null },
  'system.card': {},
};

/**
 * A second state for the windows that look different with something in them: the same answers, but a conversation with
 * messages, a plan with a card in each place, an error inbox with an error. Keyed by window kind.
 */
export const WITH_DATA: Record<string, (path: string) => unknown> = {
  conversation: (path) => {
    if (!path.startsWith('/api/history/')) return answer(path);
    const t = Date.UTC(2026, 10, 1, 12, 0, 0);
    return { total: 3, messages: [
      { role: 'user', text: 'Please fix the failing test.', ts: t, tools: [] },
      { role: 'assistant', text: 'I will look at the test first.', ts: t + 1000, tools: [{ name: 'Read', summary: 'Reading a.test.ts', id: 't1' }, { name: 'Bash', summary: 'Running: npm test', id: 't2' }] },
      { role: 'assistant', text: 'The test passes now.', ts: t + 5000, tools: [] },
    ] };
  },
  plan: (path) => {
    if (path.split('?')[0] !== '/api/plan') return answer(path);
    const st = answer(path) as Record<string, Record<string, unknown>>;
    const card = (key: string, title: string) => ({ key, title, note: 'Added 2026-11-01 by Sam \u00b7 small', by: 'Sam', added: '2026-11-01', kept: null, size: 'small', milestone: 'First', links: [], details: 'Some details.', requirements: ['R1'] });
    st.board = { ...st.board, milestones: [{ key: 'm1', title: 'First', due: '2026-12-01', note: '', details: '' }], planned: [card('p1', 'A planned card')], building: [card('b1', 'A card being built')], done: [card('d1', 'A finished card')] };
    st.ideas = { ...st.ideas, mine: [{ key: 'i1', title: 'An idea', note: 'Added 2026-11-01 by Sam \u00b7 small', by: 'Sam', added: '2026-11-01', kept: null, size: 'small', details: 'Some details.' }] };
    st.requirements = { ...st.requirements, items: [{ key: 'r1', id: 'R1', title: 'It must work', status: 'met', checked: '2026-11-01', reason: 'Tested.', features: ['A planned card'], details: '' }] };
    return st;
  },
  errors: (path) => path.split('?')[0] === '/api/errors'
    ? { items: [{ id: 1, source: 'php', project: PROJECT_PATH, level: 'error', message: 'Undefined variable $x', file: 'a.php', line: 3, url: null, count: 2, first_seen: 1, last_seen: 2, status: 'open', status_at: null, came_back: 0 }], projects: [PROJECT_PATH], counts: { open: 1 } }
    : path.startsWith('/api/errors/') ? { id: 1, source: 'php', project: PROJECT_PATH, level: 'error', message: 'Undefined variable $x', file: 'a.php', line: 3, url: null, count: 2, first_seen: 1, last_seen: 2, status: 'open', status_at: null, came_back: 0, samples: [{ at: 2, text: 'PHP Warning: Undefined variable $x' }], code: null }
    : answer(path),
};
