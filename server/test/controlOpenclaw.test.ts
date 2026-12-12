import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import { makeCtx, type TestCtx } from './testctx.js';
import { TokenStore } from '../src/services/control/tokens.js';
import { controlOpenclawPlugin } from '../src/routes/controlOpenclaw.js';
import {
  OpenClawControl, OPENCLAW, OC_REDACTED, MASK, commandAllowed, cliArgsAllowed, parseJson5, mergePatch, maskConfig, maskText,
  patchProblem, unifiedDiff, isSecretKey, looksLikeSecretValue, parseCliJson, parseVersion, formatLogEntry, safePending, changedPaths,
  fmtPath, formatDuration, patchSlug, json5Comments, holdsSecret, type Runner, type RunResult, type HealthProbe,
} from '../src/services/control/openclaw.js';
import { profile, setEditionForTests } from '../src/profile/index.js';
import { CLEAN_PROFILE } from '../src/profile/clean.js';
import { IN_CLEAN_SOURCE } from './edition.js';

// Invented OpenClaw values (the clean source carries none of the owner's): the release held and the phone pin's 3+3 bytes,
// put on the home profile for these tests only.
const realOpenclaw = { pinned: profile().openclaw.pinned, phonePin: profile().openclaw.phonePin };
beforeAll(() => {
  Object.assign(profile().openclaw, { pinned: { version: '2030.4.1', why: 'an invented reason' }, phonePin: { prefix: '1A:2B:3C', suffix: '4D:5E:6F' } });
});
afterAll(() => { Object.assign(profile().openclaw, realOpenclaw); });

/* ------------------------------------------------------------------ a fake this server (no real command ever runs) */

const NODE = OPENCLAW.node, ENTRY = OPENCLAW.entry;
const SUDO_HEAD = ['-n', '-H', '-u', OPENCLAW.user, NODE, ENTRY];

// Fake secrets: every one contains SECRET, so a response can be checked for leaks with one substring.
const S = {
  slackBot: 'xo' + 'xb-1111111111-2222222222-SECRETslackBOT',
  signing: 'SECRET-signing-value',
  openaiEnv: 'sk-' + 'proj-SECRETopenaiENVkey0123456789',
  urlPass: 'hunter2SECRET',
  urlToken: 'SECRETquerytoken',
  header: 'SECRETheaderVALUE0123456789',
  hex: 'a3f9c2e8b7d6a5f4e3d2c1b0a9f8e7d6c5b4a3f2e1d0c9b8', // opaque token under an innocent key name
};
const CONFIG: Record<string, unknown> = {
  meta: { lastTouchedVersion: '2030.4.1' },
  agents: { defaults: { model: { primary: 'anthropic/claude-sonnet-5-5' }, userTimezone: 'Europe/Berlin', heartbeat: { session: 'agent:main:node-1c2d3e4f5a6b' } } },
  gateway: { mode: 'local', bind: 'lan', auth: { mode: 'token', token: { source: 'file', provider: 'gateway_token', id: OC_REDACTED } }, nodes: { pairing: { autoApproveCidrs: ['10.77.0.0/22'] } } },
  secrets: { providers: { anthropic_key: { source: OC_REDACTED, path: OC_REDACTED, mode: OC_REDACTED } } },
  models: { providers: { anthropic: { apiKey: { source: 'file', provider: 'anthropic_key', id: OC_REDACTED } } } },
  talk: { providers: { acmevoice: { voiceId: 'Vx3TestVoice0000Ab12', modelId: 'av2' } } },
  channels: { slack: { botToken: S.slackBot, signingSecret: S.signing, relay: { note: S.hex } } },
  mcp: { servers: { docs: { url: `https://alice:${S.urlPass}@mcp.example.com/sse?token=${S.urlToken}&mode=x`, headers: { Authorization: `Bearer ${S.header}` } } } },
  env: { vars: { OPENAI_API_KEY: S.openaiEnv, TZ: 'Europe/Berlin' } },
  hooks: { internal: { entries: { 'command-logger': { enabled: true } } } },
};
const leaks = (body: string) => ['SECRET', OC_REDACTED, 'hunter2', 'xoxb-', 'sk-proj', S.hex].filter((s) => body.includes(s));

const DEVICES = {
  pending: [{ requestId: 'req-1', deviceId: 'd'.repeat(64), publicKey: 'SECRETpublicKEY', displayName: 'New Phone', platform: 'android', role: 'node',
    scopes: ['node.invoke'], remoteIp: '10.77.0.50', token: 'SECRETdeviceTOKEN', ts: 1791650000000, nested: { authToken: 'SECRETnested' }, permissions: { camera: true, note: 'SECRETperm' } }],
  paired: [{ deviceId: 'e'.repeat(64), publicKey: 'SECRETpub2', displayName: 'Test Tablet', platform: 'android', connected: true, lastSeenAtMs: 1791652667836, tokens: [{ role: 'node', scopes: [], createdAtMs: 1 }] }],
};
const NODES = { pending: [], paired: [{ nodeId: 'f'.repeat(64), displayName: 'Test Tablet', platform: 'android', connected: false, lastConnectedAtMs: 1791652600000 }] };
const LOGS = [
  { type: 'meta', file: '/tmp/openclaw/openclaw-2026-10-10.log', sourceKind: 'file', cursor: 1, size: 1 },
  { type: 'log', time: '2026-10-10T12:23:19.344+02:00', level: 'info', subsystem: 'gateway/ws', message: 'connect ok token=SECRETlogTOKEN', raw: '{}' },
  { type: 'log', time: '2026-10-10T12:23:20.001+02:00', level: 'warn', message: 'retrying with key sk-' + 'ant-api03-SECRETanthropicKEY0123456789', raw: '{}' },
  { type: 'log', time: '2026-10-10T12:23:21.500+02:00', level: 'error', message: 'usage inputTokens=1234 outputTokens=56', raw: '{}' },
  { type: 'notice', message: 'Log tail truncated (increase --limit or --max-bytes).' },
].map((x) => JSON.stringify(x)).join('\n') + '\n';

const FP_PINNED = '1A:2B:3C:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:4D:5E:6F';
const LIVE: HealthProbe = { live: true, status: 'live', fingerprint: FP_PINNED, certNotAfter: '2036-10-05T00:02:17.000Z' };
const DOWN: HealthProbe = { live: false, status: 'not running' };

interface Call { file: string; args: string[]; input?: string }
interface BoxOpts {
  sudoRefused: boolean; rpcFails: boolean; logsFail: boolean;
  dryRun: (input: string) => RunResult; apply: (input: string) => RunResult; journal: RunResult;
}

function fakeBox(over: Partial<BoxOpts> = {}) {
  const state = { config: structuredClone(CONFIG) };
  const calls: Call[] = [];
  const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: '' });
  const runner: Runner = async (file, args, opts) => {
    calls.push({ file, args: [...args], ...(opts.input !== undefined ? { input: opts.input } : {}) });
    if (file === '/usr/bin/sudo' && over.sudoRefused) return { code: 1, stdout: '', stderr: 'sudo: interactive authentication is required\n' };
    if (file === '/usr/bin/sudo' && args[4] === NODE) {
      const cli = args.slice(6).join(' ');
      if (cli === '--version') return ok('OpenClaw 2030.4.1 (3928bad)\n');
      if (cli === 'gateway call status --json') return over.rpcFails ? { code: 1, stdout: '', stderr: 'gateway closed (1006)' } : ok(JSON.stringify({ runtimeVersion: '2030.4.1' }));
      if (cli === 'gateway call config.get --json') {
        return over.rpcFails ? { code: 1, stdout: '', stderr: 'Error: gateway closed (1006 abnormal closure)' }
          : ok(JSON.stringify({ path: OPENCLAW.configPath, exists: true, raw: null, parsed: state.config, valid: true, issues: [], hash: 'hmac-sha256:x' }));
      }
      const get = /^config get (\S+) --json$/.exec(cli);
      if (get) {
        return get[1] in state.config ? ok(JSON.stringify(state.config[get[1]], null, 2))
          : { code: 1, stdout: JSON.stringify({ ok: false, error: { type: 'cli_error', message: `Config path is valid but unset: ${get[1]}.` } }), stderr: '' };
      }
      if (cli === 'config patch --stdin --dry-run --json') {
        return over.dryRun ? over.dryRun(opts.input ?? '')
          : ok(JSON.stringify({ ok: true, operations: 1, configPath: OPENCLAW.configPath, inputModes: ['json'], checks: { schema: true, resolvability: true, resolvabilityComplete: true }, refsChecked: 0, skippedExecRefs: 0 }));
      }
      if (cli === 'config patch --stdin') {
        if (over.apply) return over.apply(opts.input ?? '');
        state.config = mergePatch(state.config, JSON.parse(opts.input ?? '{}')) as Record<string, unknown>;
        return ok('Updated ~/.openclaw/openclaw.json\n');
      }
      if (cli === 'devices list --json') return ok(JSON.stringify(DEVICES));
      if (cli === 'nodes list --json') return ok(JSON.stringify(NODES));
      if (cli.startsWith('logs --json --limit ')) return over.logsFail ? { code: 1, stdout: '', stderr: 'gateway closed' } : ok(LOGS);
    }
    if (file === '/usr/bin/sudo') return ok('ActiveState=active\nSubState=running\nActiveEnterTimestamp=Wed 2026-10-07 19:02:14 CEST\n');
    if (file === '/usr/bin/systemctl') return ok('app-worker.service      loaded active   running App worker  \napp-timer.service     loaded inactive dead    App minute tick\n');
    if (file === '/usr/bin/ps') return ok(`   6578  339062 /usr/lib/systemd/systemd --user\n  86851  235726 ${NODE} --max-old-space-size=8192 ${ENTRY} gateway --port 18789 --token SECRET-ARG\n`);
    if (file === '/usr/bin/journalctl') {
      return over.journal ?? ok('2026-10-10T12:22:56+02:00 serverhost node[86851]: 2026-10-10T12:22:56.072+02:00 [ws] Authorization: Bearer SECRETbearer123456\n');
    }
    return { code: 127, stdout: '', stderr: 'unexpected command in test' };
  };
  const cliCalls = () => calls.filter((c) => c.file === '/usr/bin/sudo' && c.args[4] === NODE).map((c) => c.args.slice(6).join(' '));
  return { runner, calls, cliCalls, state };
}

/* ------------------------------------------------------------------ routes */

let t: TestCtx;
let app: FastifyInstance | null = null;
beforeAll(() => { t = makeCtx(); });
afterAll(async () => { await t.cleanup(); });
afterEach(async () => { await app?.close(); app = null; });

async function setup(box = fakeBox(), probe: { current: HealthProbe } = { current: LIVE }) {
  const store = new TokenStore();
  const pinFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-pin-')), 'openclaw-pin.json'); // each setup starts unpinned
  const svc = new OpenClawControl({ runner: box.runner, probe: async () => probe.current, tokens: store, uid: () => 1001, pinFile });
  app = await buildApp(t.ctx, [controlOpenclawPlugin(svc)]);
  return { box, store, svc, probe, pinFile };
}
const B = '/api/control/openclaw';
const get = (url: string) => app!.inject({ method: 'GET', url: B + url, headers: { cookie: t.cookie } });
const post = (url: string, body: unknown, headers: Record<string, string> = { cookie: t.cookie, 'x-csrf-token': t.csrf }) =>
  app!.inject({ method: 'POST', url: B + url, headers, payload: body as Record<string, unknown> });

describe('GET /status', () => {
  it('reports versions, the TLS pin, uptime and services, and never process arguments', async () => {
    const { box } = await setup();
    const res = await get('/status');
    expect(res.statusCode).toBe(200);
    const b = res.json();
    expect(b).toMatchObject({
      installed: true, version: '2030.4.1', runningVersion: '2030.4.1', pinnedVersion: '2030.4.1', versionMatchesPin: true,
      live: true, status: 'live', fingerprint: FP_PINNED, pinMatches: true, uptime: '2d 17h 28m', controlUi: OPENCLAW.controlUi,
      cli: { available: true },
    });
    expect(b.dashboards).toEqual(profile().assistantDashboards); // the profile's (home: the assistant's dashboard; clean: none)
    expect(b.services).toEqual([
      { unit: `openclaw-gateway.service (user ${OPENCLAW.user})`, active: 'active (running)', since: 'Wed 2026-10-07 19:02:14 CEST' },
      { unit: 'app-worker.service', active: 'active (running)' },
      { unit: 'app-timer.service', active: 'inactive (dead)' },
    ]);
    expect(leaks(res.body)).toEqual([]);
    // The user unit is read as the openclaw user from its own systemd --user manager.
    expect(box.calls.some((c) => c.file === '/usr/bin/sudo' && c.args.includes('XDG_RUNTIME_DIR=/run/user/1001') && c.args.includes('show'))).toBe(true);
  });

  it('flags a certificate that is not the pinned one and a version off the pin', async () => {
    const box = fakeBox();
    const run = box.runner;
    const runner: Runner = async (f, a, o) => (a.join(' ').endsWith('--version') ? { code: 0, stdout: 'OpenClaw 2030.4.7 (abc)\n', stderr: '' } : run(f, a, o));
    await setup({ ...box, runner }, { current: { ...LIVE, fingerprint: 'AA:BB:CC:00:4D:5E:6F' } });
    const b = (await get('/status')).json();
    expect(b).toMatchObject({ version: '2030.4.7', versionMatchesPin: false, pinMatches: false });
  });

  it('says plainly when sudo to the openclaw user is refused', async () => {
    await setup(fakeBox({ sudoRefused: true }), { current: DOWN });
    const b = (await get('/status')).json();
    expect(b).toMatchObject({ installed: true, version: null, live: false, status: 'not running', pinMatches: null, fingerprint: null });
    expect(b.cli.available).toBe(false);
    expect(b.cli.reason).toMatch(/sudo: interactive authentication is required/);
  });

  it("doesn't retry a refused sudo on every poll", async () => {
    const { box } = await setup(fakeBox({ sudoRefused: true }), { current: DOWN });
    await get('/status');
    const tried = box.calls.filter((c) => c.file === '/usr/bin/sudo').length;
    expect(tried).toBeGreaterThan(0);
    const again = (await get('/status')).json();
    expect(again.cli.reason).toMatch(/sudo: interactive authentication is required/);
    expect(box.calls.filter((c) => c.file === '/usr/bin/sudo')).toHaveLength(tried);
  });

  it('shares one check between concurrent callers', async () => {
    const { box } = await setup();
    await Promise.all([get('/status'), get('/status'), get('/status')]);
    expect(box.cliCalls().filter((c) => c === 'gateway call status --json')).toHaveLength(1);
  });
});

describe('GET /config', () => {
  it('masks every secret, keeps names and ordinary settings, and lists the masked paths', async () => {
    await setup();
    const res = await get('/config');
    const b = res.json();
    expect(res.statusCode).toBe(200);
    expect(leaks(res.body)).toEqual([]);
    expect(b.available).toBe(true);
    expect(b.source).toBe('gateway');
    expect(b.config.agents.defaults.userTimezone).toBe('Europe/Berlin');
    expect(b.config.talk.providers.acmevoice.voiceId).toBe('Vx3TestVoice0000Ab12');
    expect(b.config.gateway.nodes.pairing.autoApproveCidrs).toEqual(['10.77.0.0/22']);
    // How secrets are set up shows (mode, source, provider); the secrets themselves and their ids don't.
    expect(b.config.gateway.auth).toEqual({ mode: 'token', token: { source: 'file', provider: 'gateway_token', id: MASK } });
    expect(b.config.models.providers.anthropic.apiKey).toEqual({ source: 'file', provider: 'anthropic_key', id: MASK });
    expect(b.config.secrets.providers.anthropic_key).toEqual({ source: MASK, path: MASK, mode: MASK });
    expect(b.config.channels.slack).toEqual({ botToken: MASK, signingSecret: MASK, relay: { note: MASK } });
    expect(b.config.mcp.servers.docs).toEqual({ url: `https://${MASK}@mcp.example.com/sse?token=${MASK}&mode=x`, headers: { Authorization: MASK } });
    expect(b.config.env.vars).toEqual({ OPENAI_API_KEY: MASK, TZ: MASK });
    expect(b.secretPaths).toEqual(expect.arrayContaining([
      'gateway.auth.token.id', 'secrets.providers.anthropic_key.path', 'models.providers.anthropic.apiKey.id',
      'channels.slack.botToken', 'channels.slack.signingSecret', 'channels.slack.relay.note', 'mcp.servers.docs.url',
      'mcp.servers.docs.headers.Authorization', 'env.vars.OPENAI_API_KEY',
    ]));
    expect(b.secretPaths).not.toContain('agents.defaults.userTimezone');
    expect(b.secretPaths).not.toContain('gateway.auth.mode');
    expect(b.secretPaths).not.toContain('talk.providers.acmevoice.voiceId');
  });

  it('reads section by section with `config get` when the gateway is not answering', async () => {
    const { box } = await setup(fakeBox(), { current: DOWN });
    const b = (await get('/config')).json();
    expect(b).toMatchObject({ available: true, source: 'cli' });
    expect(b.note).toMatch(/resolved config/);
    expect(b.config.agents.defaults.userTimezone).toBe('Europe/Berlin');
    expect(b.config.channels.slack.botToken).toBe(MASK);
    expect(box.cliCalls()).not.toContain('gateway call config.get --json');
    expect(box.cliCalls().every((c) => /^config get \w+ --json$/.test(c))).toBe(true);
  });

  it('falls back to `config get` when the gateway call fails although /healthz answers', async () => {
    const { box } = await setup(fakeBox({ rpcFails: true }));
    const b = (await get('/config')).json();
    expect(b).toMatchObject({ available: true, source: 'cli' });
    expect(box.cliCalls()[0]).toBe('gateway call config.get --json');
  });

  it('is unavailable, with the reason, when sudo is refused', async () => {
    await setup(fakeBox({ sudoRefused: true }));
    const b = (await get('/config')).json();
    expect(b).toEqual({ available: false, reason: expect.stringMatching(/sudo: interactive authentication is required/), config: null, secretPaths: [] });
  });

  it('tries sudo once, not once per section, when the gateway is down and sudo is refused', async () => {
    const { box } = await setup(fakeBox({ sudoRefused: true }), { current: DOWN });
    const b = (await get('/config')).json();
    expect(b.available).toBe(false);
    expect(b.reason).toMatch(/the gateway is not running; reading the file: CodeWorks can't run OpenClaw's command line/);
    expect(box.calls.filter((c) => c.file === '/usr/bin/sudo')).toHaveLength(1);
  });
});

describe('maskConfig: what a secret section may show', () => {
  it('shows plain descriptors (mode, type, enabled...) but never a secret-looking value, a long one, or anything else', () => {
    const { value, secretPaths } = maskConfig({ auth: { mode: 'sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz0123', type: 'bearer', provider: 'some value with spaces', enabled: true, id: 'x', token: 'abc' } });
    expect(value).toEqual({ auth: { mode: MASK, type: 'bearer', provider: MASK, enabled: true, id: MASK, token: MASK } });
    expect(secretPaths.sort()).toEqual(['auth.id', 'auth.mode', 'auth.provider', 'auth.token']);
    // Env, header and cookie values stay masked whatever their names (an env var named MODE can hold a password).
    expect(maskConfig({ env: { mode: 'x', TZ: 'Europe/Berlin', vars: { SOURCE: 'hunter2' } }, headers: { type: 'json' }, mcp: { s: { headers: { Mode: 'abc' } } }, cookies: { kind: 'k' } }).value)
      .toEqual({ env: { mode: MASK, TZ: MASK, vars: { SOURCE: MASK } }, headers: { type: MASK }, mcp: { s: { headers: { Mode: MASK } } }, cookies: { kind: MASK } });
  });
});

describe('POST /config/preview', () => {
  const PATCH = `// a comment, as in a project's config/patches
{ agents: { defaults: { userTimezone: 'America/New_York', }, }, }`;

  it("runs OpenClaw's dry run on exactly the canonical patch, returns the diff and a token, and writes nothing", async () => {
    const { box } = await setup();
    const res = await post('/config/preview', { patch: PATCH });
    expect(res.statusCode).toBe(200);
    const b = res.json();
    expect(b.ok).toBe(true);
    expect(typeof b.token).toBe('string');
    expect(b.changes).toBe(1);
    expect(b.diff).toContain('-      "userTimezone": "Europe/Berlin",');
    expect(b.diff).toContain('+      "userTimezone": "America/New_York",');
    expect(b.diff.startsWith('--- openclaw.json (now)\n+++ openclaw.json (after the patch)\n@@ ')).toBe(true);
    expect(JSON.parse(b.dryRunOutput)).toMatchObject({ ok: true, checks: { schema: true } });
    expect(b.command).toBe('sudo -u openclaw openclaw config patch --stdin');
    expect(b.effect).toMatch(/CodeWorks restarts nothing/);
    const dry = box.calls.find((c) => c.args.join(' ').endsWith('config patch --stdin --dry-run --json'))!;
    expect(dry.args).toEqual([...SUDO_HEAD, 'config', 'patch', '--stdin', '--dry-run', '--json']);
    expect(dry.input).toBe('{"agents":{"defaults":{"userTimezone":"America/New_York"}}}');
    expect(box.cliCalls()).not.toContain('config patch --stdin');
    expect(leaks(res.body)).toEqual([]);
  });

  it('shows a change to a secret-holding key as "•••• (changed)" without revealing anything; its setup (provider, source) shows', async () => {
    await setup();
    const res = await post('/config/preview', { patch: "{ models: { providers: { anthropic: { apiKey: { source: 'file', provider: 'anthropic_key_v2', id: 'value' } } } } }" });
    const b = res.json();
    expect(b.ok).toBe(true);
    expect(b.diff).toContain(`\n-          "id": "${MASK}"\n`);
    expect(b.diff).toContain(`\n+          "id": "${MASK} (changed)"\n`);
    expect(b.diff).toContain('\n-          "provider": "anthropic_key",\n');
    expect(b.diff).toContain('\n+          "provider": "anthropic_key_v2",\n'); // which secret file: a reference, not a secret
    expect(b.diff).toContain('\n           "source": "file",\n'); // unchanged: context, not a change
    expect(b.diff).not.toContain('"value"');
    expect(leaks(res.body)).toEqual([]);
  });

  it.each([
    ['an inline secret', '{ channels: { slack: { botToken: "xo' + 'xb-123-456-abcdefghijkl" } } }', /looks like an inline secret/],
    ['a token-looking value anywhere', '{ agents: { defaults: { note: "sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz0123" } } }', /inline secret/],
    ['a masked placeholder copied from the view', `{ gateway: { auth: { token: { id: "${MASK}" } } } }`, /masked placeholder/],
    ["OpenClaw's own redaction marker", `{ x: { y: "${OC_REDACTED}" } }`, /masked placeholder/],
    ['meta', '{ meta: { lastTouchedVersion: "2030.4.7" } }', /maintained by OpenClaw itself/],
    ['auto-update', '{ update: { auto: { enabled: true } } }', /pinned to 2030\.4\.1/],
    ['a change of update channel', '{ update: { channel: "beta" } }', /pinned/],
    ['invalid JSON5', '{ agents: { ', /isn't valid JSON5: Unexpected end of the patch/],
    ['an array', '[1, 2]', /must be a JSON5 object/],
    ['an empty patch', '{}', /empty/],
    ['a patch that changes nothing', "{ agents: { defaults: { userTimezone: 'Europe/Berlin' } } }", /doesn't change anything/],
    ['a prototype key', '{ __proto__: { polluted: true } }', /not allowed/],
  ])('refuses %s before running anything', async (_name, patch, msg) => {
    const { box } = await setup();
    const res = await post('/config/preview', { patch });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(msg);
    expect(box.cliCalls().filter((c) => c.startsWith('config patch'))).toEqual([]);
  });

  it('refuses a missing or oversized patch', async () => {
    await setup();
    expect((await post('/config/preview', {})).statusCode).toBe(400);
    expect((await post('/config/preview', { patch: 42 })).statusCode).toBe(400);
    const big = `{ agents: { defaults: { heartbeat: { prompt: "${'x'.repeat(70_000)}" } } } }`;
    expect((await post('/config/preview', { patch: big })).json().error).toMatch(/larger than 64 KB/);
  });

  it("passes OpenClaw's verdict through when its dry run rejects the patch, and gives no token", async () => {
    const dryRun = (): RunResult => ({
      code: 1, stderr: '',
      stdout: JSON.stringify({ ok: false, operations: 1, checks: { schema: true }, errors: [{ kind: 'schema', message: '- agents.defaults.userTimezone: Invalid input: expected string, received number' }] }),
    });
    await setup(fakeBox({ dryRun }));
    const b = (await post('/config/preview', { patch: '{ agents: { defaults: { userTimezone: 42 } } }' })).json();
    expect(b.ok).toBe(false);
    expect(b.token).toBeNull();
    expect(b.dryRunOutput).toMatch(/expected string, received number/);
  });

  it('is behind login and CSRF', async () => {
    await setup();
    expect((await post('/config/preview', { patch: PATCH }, { cookie: t.cookie })).statusCode).toBe(403);
    expect((await post('/config/preview', { patch: PATCH }, {})).statusCode).toBe(401);
    expect((await app!.inject({ method: 'GET', url: `${B}/config` })).statusCode).toBe(401);
  });
});

describe('POST /config/apply', () => {
  const PATCH = "{ agents: { defaults: { userTimezone: 'America/New_York' } } }";
  const CANON = '{"agents":{"defaults":{"userTimezone":"America/New_York"}}}';

  it('applies exactly the previewed patch, once', async () => {
    const { box } = await setup();
    const { token } = (await post('/config/preview', { patch: PATCH })).json();
    const res = await post('/config/apply', { token });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, output: 'Updated ~/.openclaw/openclaw.json' });
    const applied = box.calls.filter((c) => same(c.args, [...SUDO_HEAD, 'config', 'patch', '--stdin']));
    expect(applied).toHaveLength(1);
    expect(applied[0].input).toBe(CANON);
    expect((box.state.config.agents as { defaults: { userTimezone: string } }).defaults.userTimezone).toBe('America/New_York');
    const again = await post('/config/apply', { token });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatch(/expired or was already used/);
    expect(box.calls.filter((c) => same(c.args, [...SUDO_HEAD, 'config', 'patch', '--stdin']))).toHaveLength(1);
  });

  it('saves the applied patch, as written, as the next numbered file in a project\'s config/patches', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-patches-'));
    try {
      for (const f of ['01-core.json5', '19-heartbeat.json5', '20-bootstrap-live.json5', 'README.md']) fs.writeFileSync(path.join(dir, f), '{}');
      const box = fakeBox();
      const svc = new OpenClawControl({ runner: box.runner, probe: async () => LIVE, tokens: new TokenStore(), uid: () => 1001, patchesDir: dir, now: () => new Date(2026, 9, 10, 15, 4) });
      app = await buildApp(t.ctx, [controlOpenclawPlugin(svc)]);
      const text = "// New York time for the agents\n" + PATCH + '\n';
      const pv = (await post('/config/preview', { patch: text, saveAs: 'New York time!' })).json();
      expect(pv.saveAs).toBe('new-york-time');
      expect(pv.effect).toContain(`saved as ${dir}/<next number>-new-york-time.json5`);
      const res = (await post('/config/apply', { token: pv.token })).json();
      expect(res.ok).toBe(true);
      const file = path.join(dir, '21-new-york-time.json5');
      expect(res.output).toContain(`Saved your patch as ${file}.`);
      expect(fs.readFileSync(file, 'utf8')).toBe(`// Applied from CodeWorks (Control tab) on 2026-10-10 15:04.\n// New York time for the agents\n${PATCH}\n`);
      // No name: applied, nothing saved.
      const pv2 = (await post('/config/preview', { patch: "{ agents: { defaults: { userTimezone: 'America/Denver' } } }" })).json();
      expect(pv2.saveAs).toBe('');
      expect((await post('/config/apply', { token: pv2.token })).json().output).not.toMatch(/Saved your patch/);
      expect(fs.readdirSync(dir).filter((f) => f.startsWith('22-'))).toEqual([]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it("never saves a patch whose comments look like they hold a secret (they'd go into a project's repo)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-patches-'));
    try {
      const box = fakeBox();
      const svc = new OpenClawControl({ runner: box.runner, probe: async () => LIVE, tokens: new TokenStore(), uid: () => 1001, patchesDir: dir });
      app = await buildApp(t.ctx, [controlOpenclawPlugin(svc)]);
      const text = '// old key was sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz012345\n' + PATCH;
      const pv = (await post('/config/preview', { patch: text, saveAs: 'timezone' })).json();
      expect(pv.ok).toBe(true);
      expect(pv.saveAs).toBe('');
      expect(pv.effect).toMatch(/won't be saved .*looks like it holds a secret/);
      expect((await post('/config/apply', { token: pv.token })).json().ok).toBe(true);
      expect(fs.readdirSync(dir)).toEqual([]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('reads JSON5 comments (not // inside strings) and spots secret-looking text', () => {
    expect(json5Comments('// one\n{ a: "https://x.example/y", b: \'it\\\'s // not\', /* two */ c: 1 } // three')).toEqual([' one', ' two ', ' three']);
    expect(holdsSecret(' old key sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz')).toBe(true);
    expect(holdsSecret('Authorization: Bearer abc.def-ghi_jkl123')).toBe(true);
    expect(holdsSecret('see https://bob:pw@host.example/x')).toBe(true);
    expect(holdsSecret('id 1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d')).toBe(true);
    expect(holdsSecret(' Heartbeat: deliver errands via notify (gateway token ref)')).toBe(false);
  });

  it('patch file names: letters, digits and dashes only', () => {
    expect(patchSlug('Heartbeat: errands (v2).json5')).toBe('heartbeat-errands-v2');
    expect(patchSlug('../../etc/passwd')).toBe('etc-passwd');
    expect(patchSlug('   ')).toBe('');
    expect(patchSlug(42)).toBe('');
    expect(patchSlug('x'.repeat(80))).toHaveLength(48);
  });

  it("refuses unknown tokens and another route's tokens without running anything", async () => {
    const { box, store } = await setup();
    const foreign = store.create({ kind: 'claude-plugin', command: 'claude plugin enable x' });
    for (const body of [{ token: foreign }, { token: 'x'.repeat(40) }, {}, { token: 7 }]) {
      const res = await post('/config/apply', body);
      expect(res.statusCode).toBe(409);
    }
    expect(box.cliCalls().filter((c) => c.startsWith('config patch'))).toEqual([]);
  });

  it('refuses when openclaw.json changed since the preview', async () => {
    const { box } = await setup();
    const { token } = (await post('/config/preview', { patch: PATCH })).json();
    (box.state.config.talk as { providers: { acmevoice: { voiceId: string } } }).providers.acmevoice.voiceId = 'someone-else';
    const res = await post('/config/apply', { token });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/changed since the preview/);
    expect(box.cliCalls()).not.toContain('config patch --stdin');
  });

  it('refuses when the gateway stopped answering since the preview (different view of the config)', async () => {
    const probe = { current: LIVE };
    const { box } = await setup(fakeBox(), probe);
    const { token } = (await post('/config/preview', { patch: PATCH })).json();
    probe.current = DOWN;
    const res = await post('/config/apply', { token });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/stopped answering/);
    expect(box.cliCalls()).not.toContain('config patch --stdin');
  });

  it('runs applies one at a time: of two previews of the same config, only the first applies', async () => {
    const { box } = await setup();
    const a = (await post('/config/preview', { patch: PATCH })).json().token;
    const b = (await post('/config/preview', { patch: "{ agents: { defaults: { userTimezone: 'Europe/London' } } }" })).json().token;
    const [ra, rb] = await Promise.all([post('/config/apply', { token: a }), post('/config/apply', { token: b })]);
    expect([ra.statusCode, rb.statusCode].sort()).toEqual([200, 409]);
    expect(box.cliCalls().filter((c) => c === 'config patch --stdin')).toHaveLength(1);
  });

  it("reports OpenClaw's failure with secrets masked", async () => {
    const apply = (): RunResult => ({ code: 1, stdout: '', stderr: 'Error: write failed for token=SECRETfailTOKEN' });
    await setup(fakeBox({ apply }));
    const { token } = (await post('/config/preview', { patch: PATCH })).json();
    const res = await post('/config/apply', { token });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: false, output: `Error: write failed for token=${MASK}` });
  });
});

describe('GET /pairings', () => {
  it('lists pending requests with identifying fields only, plus who is paired', async () => {
    await setup();
    const res = await get('/pairings');
    const b = res.json();
    expect(leaks(res.body)).toEqual([]);
    expect(b.available).toBe(true);
    expect(b.devices).toEqual([{ requestId: 'req-1', deviceId: 'd'.repeat(64), displayName: 'New Phone', platform: 'android', role: 'node', scopes: ['node.invoke'], remoteIp: '10.77.0.50', ts: 1791650000000, permissions: { camera: true } }]);
    expect(b.nodes).toEqual([]);
    expect(b.paired).toEqual([
      { kind: 'device', name: 'Test Tablet', platform: 'android', connected: true, lastSeenAt: 1791652667836 },
      { kind: 'node', name: 'Test Tablet', platform: 'android', connected: false, lastSeenAt: 1791652600000 },
    ]);
  });

  it('is unavailable without asking the CLI when the gateway is down', async () => {
    const { box } = await setup(fakeBox(), { current: DOWN });
    const b = (await get('/pairings')).json();
    expect(b).toMatchObject({ available: false, devices: [], nodes: [] });
    expect(b.reason).toMatch(/not running/);
    expect(box.cliCalls()).toEqual([]);
  });

  it('has no route that approves anything', async () => {
    await setup();
    for (const url of ['/pairings/approve', '/devices/approve', '/nodes/approve']) expect((await post(url, { requestId: 'req-1' })).statusCode).toBe(404);
  });
});

describe('GET /logs', () => {
  it('formats and masks the gateway log, dropping the truncation notice', async () => {
    const { box } = await setup();
    const res = await get('/logs?lines=50');
    expect(leaks(res.body)).toEqual([]);
    expect(res.json()).toEqual({
      available: true, source: 'gateway',
      lines: [
        `2026-10-10 12:23:19 INFO  [gateway/ws] connect ok token=${MASK}`,
        `2026-10-10 12:23:20 WARN  retrying with key ${MASK}`,
        '2026-10-10 12:23:21 ERROR usage inputTokens=1234 outputTokens=56',
      ],
    });
    expect(box.cliCalls()).toContain('logs --json --limit 50');
  });

  it('asks for 200 lines by default and never more than 1000', async () => {
    const { box } = await setup();
    await get('/logs');
    await get('/logs?lines=50000');
    await get('/logs?lines=abc');
    expect(box.cliCalls().filter((c) => c.startsWith('logs'))).toEqual(['logs --json --limit 200', 'logs --json --limit 1000', 'logs --json --limit 200']);
  });

  it("falls back to the gateway's journal when the gateway is down", async () => {
    const { box } = await setup(fakeBox(), { current: DOWN });
    const b = (await get('/logs?lines=20')).json();
    expect(b.source).toBe('journal');
    expect(b.lines).toEqual([`2026-10-10T12:22:56+02:00 2026-10-10T12:22:56.072+02:00 [ws] Authorization: ${MASK} ${MASK}`]);
    expect(box.calls.find((c) => c.file === '/usr/bin/journalctl')!.args).toEqual(['_SYSTEMD_USER_UNIT=openclaw-gateway.service', '-n', '20', '--no-pager', '-o', 'short-iso']);
  });

  it('is unavailable when neither source works', async () => {
    await setup(fakeBox({ logsFail: true, journal: { code: 1, stdout: '', stderr: 'No journal files were found.' } }));
    const b = (await get('/logs')).json();
    expect(b).toMatchObject({ available: false, lines: [] });
    expect(b.reason).toMatch(/No journal files were found/);
  });
});

/* ------------------------------------------------------------------ the allowlist */

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

describe('command allowlist', () => {
  it('allows only the exact OpenClaw argument shapes CodeWorks uses', () => {
    for (const a of [['--version'], ['gateway', 'call', 'config.get', '--json'], ['gateway', 'call', 'status', '--json'], ['devices', 'list', '--json'],
      ['nodes', 'list', '--json'], ['config', 'get', 'gateway', '--json'], ['logs', '--json', '--limit', '200']]) expect(cliArgsAllowed(a)).toBe(true);
    expect(cliArgsAllowed(['config', 'patch', '--stdin', '--dry-run', '--json'], true)).toBe(true);
    expect(cliArgsAllowed(['config', 'patch', '--stdin'], true)).toBe(true);
    expect(cliArgsAllowed(['config', 'patch', '--stdin'])).toBe(false); // without input it would wait on stdin
    for (const a of [
      ['config', 'patch', '--stdin', '--dry-run', '--json', '--allow-exec'], ['config', 'patch', '--file', '/tmp/p.json5'],
      ['config', 'set', 'gateway.bind', 'lan'], ['config', 'unset', 'talk'], ['config', 'get', 'gateway.auth.token', '--json'],
      ['devices', 'approve', 'req-1'], ['nodes', 'approve', 'req-1'], ['pairing', 'approve', 'x'], ['update'], ['gateway', 'restart'],
      ['gateway', 'call', 'config.apply', '--json'], ['gateway', 'auth-token', '--show'], ['logs', '--follow'], ['logs', '--json', '--limit', '5000'],
      ['logs', '--json', '--limit', '0'], ['doctor', '--fix'], [],
    ]) { expect(cliArgsAllowed(a)).toBe(false); expect(cliArgsAllowed(a, true)).toBe(false); }
    expect(cliArgsAllowed(['--version'], true)).toBe(false); // stdin only for config patch
  });

  it('checks the program, the user, the node binary and every argument', () => {
    expect(commandAllowed('/usr/bin/sudo', [...SUDO_HEAD, '--version'])).toBe(true);
    expect(commandAllowed('/usr/bin/sudo', ['-n', '-H', '-u', 'root', NODE, ENTRY, '--version'])).toBe(false);
    expect(commandAllowed('/usr/bin/sudo', ['-H', '-u', OPENCLAW.user, NODE, ENTRY, '--version'])).toBe(false);
    expect(commandAllowed('/usr/bin/sudo', ['-n', '-H', '-u', OPENCLAW.user, NODE === '/usr/bin/node' ? '/usr/local/bin/node' : '/usr/bin/node', ENTRY, '--version'])).toBe(false); // another node
    expect(commandAllowed('sudo', [...SUDO_HEAD, '--version'])).toBe(false);
    const show = ['-n', '-H', '-u', OPENCLAW.user, 'XDG_RUNTIME_DIR=/run/user/1001', '/usr/bin/systemctl', '--user', 'show', 'openclaw-gateway.service', '--no-pager', '-p', 'ActiveState,SubState,ActiveEnterTimestamp'];
    expect(commandAllowed('/usr/bin/sudo', show)).toBe(true);
    expect(commandAllowed('/usr/bin/sudo', show.map((x) => (x === 'show' ? 'restart' : x)))).toBe(false);
    expect(commandAllowed('/usr/bin/sudo', show.map((x) => (x.startsWith('XDG') ? 'LD_PRELOAD=/tmp/x.so' : x)))).toBe(false);
    expect(commandAllowed('/usr/bin/sudo', [...show, '--all'])).toBe(false);
    expect(commandAllowed('/usr/bin/ps', ['-u', OPENCLAW.user, '-o', 'pid=,etimes=,args='])).toBe(true);
    expect(commandAllowed('/usr/bin/ps', ['-ef'])).toBe(false);
    expect(commandAllowed('/usr/bin/systemctl', ['list-units', '--type=service', '--all', '--no-legend', '--plain', '--no-pager', ...profile().extraUnitGlobs, 'openclaw*'])).toBe(true);
    expect(commandAllowed('/usr/bin/systemctl', ['restart', 'app-queue.service'])).toBe(false);
    expect(commandAllowed('/usr/bin/journalctl', ['_SYSTEMD_USER_UNIT=openclaw-gateway.service', '-n', '200', '--no-pager', '-o', 'short-iso'])).toBe(true);
    expect(commandAllowed('/usr/bin/journalctl', ['--vacuum-time=1s', '-n', '200', '--no-pager', '-o', 'short-iso'])).toBe(false);
    expect(commandAllowed('/usr/bin/journalctl', ['_SYSTEMD_USER_UNIT=openclaw-gateway.service', '-n', '200', '--no-pager', '-o', 'short-iso'], true)).toBe(false);
    for (const f of ['/bin/sh', '/usr/bin/tmux', '/usr/bin/kill', '/usr/local/bin/snap', '/usr/bin/node']) expect(commandAllowed(f, ['-c', 'id'])).toBe(false);
  });

  it('refuses anything else before it reaches the runner', async () => {
    const runner = vi.fn<Runner>(async () => ({ code: 0, stdout: '', stderr: '' }));
    const svc = new OpenClawControl({ runner, probe: async () => LIVE, tokens: new TokenStore(), uid: () => 1001 });
    await expect(svc.cli(['devices', 'approve', 'req-1'])).rejects.toThrow(/allowlist/);
    await expect(svc.cli(['config', 'patch', '--stdin'])).rejects.toThrow(/allowlist/);
    await expect(svc.cli(['--version'], { input: 'x' })).rejects.toThrow(/allowlist/);
    await expect(svc.run('/bin/sh', ['-c', 'id'])).rejects.toThrow(/allowlist/);
    expect(runner).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ helpers */

describe('JSON5 reader', () => {
  it('reads what the owner writes in the patches folder', () => {
    const src = String.raw`// comment
{
  /* block */ a: 1, 'b': "two", c: [1, 2,],
  d: { e: null, }, f: .5, g: +1, h: 0x1F, i: 'it\'s', j: "line\
continued", k: 'é\x41', $l: true, _m: false, n: -0x10, o: 5., p: 1e3, "q r": 'x',
}`;
    expect(parseJson5(src)).toEqual({ a: 1, b: 'two', c: [1, 2], d: { e: null }, f: 0.5, g: 1, h: 31, i: "it's", j: 'linecontinued', k: 'éA', $l: true, _m: false, n: -16, o: 5, p: 1000, 'q r': 'x' });
    const patch02 = `// Move the Gateway auth token out of openclaw.json into a 0600 secret file.
{
  secrets: {
    providers: {
      gateway_token: { source: "file", path: "/srv/claw/.openclaw/secrets/gateway-token", mode: "singleValue" },
    },
  },
  gateway: {
    auth: {
      mode: "token",
      token: { source: "file", provider: "gateway_token", id: "value" },
    },
  },
}`;
    const p = parseJson5(patch02) as Record<string, unknown>;
    expect(p).toEqual({
      secrets: { providers: { gateway_token: { source: 'file', path: '/srv/claw/.openclaw/secrets/gateway-token', mode: 'singleValue' } } },
      gateway: { auth: { mode: 'token', token: { source: 'file', provider: 'gateway_token', id: 'value' } } },
    });
    expect(patchProblem(p)).toBeNull(); // file SecretRefs are fine
  });

  it.each([
    ["{ a: 'x }", /Unterminated string/],
    ['{ a: 1 } trailing', /Unexpected text after the end/],
    ['{ a: 1,, }', /Expected a key/],
    ['{ a: Infinity }', /Infinity and NaN/],
    ['{ a: -NaN }', /Infinity and NaN/],
    ['{ a: 01 }', /Leading zeros/],
    ['{ a: 1 /* open', /Unterminated comment/],
    ['{ a: "x\ny" }', /Line break inside a string/],
    ['{ a: 1 b: 2 }', /Expected "," or "}"/],
    ['{ "constructor": 1 }', /not allowed/],
    ['{ a: 12abc }', /after a number/],
    ['{\n  a: @\n}', /Unexpected character \(line 2, column 6\)/],
    ['['.repeat(70) + ']'.repeat(70), /Nested too deeply/],
  ])('rejects %j', (src, msg) => {
    expect(() => parseJson5(src)).toThrow(msg);
  });

  it('never pollutes prototypes', () => {
    expect(() => parseJson5('{ "__proto__": { "polluted": true } }')).toThrow(/not allowed/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('patch helpers', () => {
  it("merges like OpenClaw's config patch: objects merge, arrays and scalars replace, null deletes", () => {
    const base = { a: { b: 1, c: 2 }, d: [1, 2], e: 'x' };
    expect(mergePatch(base, { a: { b: null, f: 3 }, d: [3], e: { g: 1 } })).toEqual({ a: { c: 2, f: 3 }, d: [3], e: { g: 1 } });
    expect(base).toEqual({ a: { b: 1, c: 2 }, d: [1, 2], e: 'x' }); // untouched
    expect(changedPaths({ a: { b: 1 }, c: [1] }, { a: { b: 2 }, c: [1], d: 'x' })).toEqual(new Set(['a.b', 'd']));
  });

  it('judges patches', () => {
    expect(patchProblem({})).toMatch(/empty/);
    expect(patchProblem({ update: { checkOnStart: false } })).toBeNull();
    expect(patchProblem({ update: { auto: { enabled: true } } })).toMatch(/pinned/);
    expect(patchProblem({ gateway: { auth: { mode: 'token' } } })).toBeNull();
    expect(patchProblem({ gateway: { auth: { token: 'abc' } } })).toMatch(/gateway\.auth\.token looks like an inline secret/);
    expect(patchProblem({ env: { vars: { OPENAI_API_KEY: 'whatever' } } })).toMatch(/inline secret/);
    expect(patchProblem({ mcp: { servers: { x: { headers: { Authorization: 'Bearer abc' } } } } })).toMatch(/inline secret/);
    expect(patchProblem({ talk: { providers: { acmevoice: { voiceId: 'Vx3TestVoice0000Ab12' } } } })).toBeNull();
  });

  it.skipIf(IN_CLEAN_SOURCE)("names this edition's OpenClaw folder and user, never the home layout on a clean server", () => {
    const sudoNo: RunResult = { code: 1, stdout: '', stderr: 'sudo: a password is required' };
    expect(patchProblem({ gateway: { auth: { token: 'abc' } } })).toContain('a 0600 file under /home/openclaw/.openclaw/secrets and');
    expect(OpenClawControl.failure(sudoNo)).toContain('as the openclaw user (sudo:');
    const back = setEditionForTests('clean');
    try {
      const dir = path.join(path.dirname(CLEAN_PROFILE.openclaw.configPath), 'secrets');
      const msg = patchProblem({ gateway: { auth: { token: 'abc' } } })!;
      expect(msg).toContain(`a 0600 file under ${dir} and`);
      expect(msg).not.toContain('/home/openclaw');
      expect(OpenClawControl.failure(sudoNo)).toContain(`as the ${CLEAN_PROFILE.openclaw.user} user (sudo:`);
    } finally { back(); }
  });

  it('writes a unified diff', () => {
    expect(unifiedDiff('a\nb', 'a\nb')).toBe('');
    expect(unifiedDiff('a\nb\nc\nd\ne\nf\ng\nh', 'a\nb\nc\nX\ne\nf\ng\nh')).toBe('--- a\n+++ b\n@@ -1,7 +1,7 @@\n a\n b\n c\n-d\n+X\n e\n f\n g');
    const long = Array.from({ length: 30 }, (_, i) => `l${i}`);
    const changed = long.map((l, i) => (i === 2 || i === 25 ? `${l}!` : l));
    const d = unifiedDiff(long.join('\n'), changed.join('\n'));
    expect(d.match(/^@@/gm)).toHaveLength(2);
    expect(d).toContain('@@ -1,6 +1,6 @@');
    expect(d).toContain('@@ -23,7 +23,7 @@');
    expect(unifiedDiff('a', 'a\nb')).toBe('--- a\n+++ b\n@@ -1,1 +1,2 @@\n a\n+b');
  });
});

describe('secret handling', () => {
  it('knows secret key names', () => {
    for (const k of ['apiKey', 'botToken', 'clientSecret', 'password', 'signingSecret', 'token', 'secrets', 'auth', 'env', 'headers', 'Authorization', 'OPENAI_API_KEY', 'webhookUrl', 'privateKey', 'passphrase']) expect(isSecretKey(k)).toBe(true);
    for (const k of ['mainKey', 'sessionKey', 'maxTokens', 'tokenFile', 'keyPath', 'apiKeyEnv', 'voiceId', 'userTimezone', 'authProfileId', 'mode']) expect(isSecretKey(k)).toBe(false);
  });

  it('spots credential-looking values but not ordinary settings', () => {
    for (const v of ['sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz', 'xo' + 'xb-1234567890-abcdefghij', 'a'.repeat(30) + '0123456789', 'gh' + 'p_abcdefghijklmnopqrstuvwxyz0123', 'eyJhbGciOiJIUzI1NiJ9.' + 'eyJzdWIiOiIxIn0.c2lnbmF0dXJlLXZhbHVl']) expect(looksLikeSecretValue(v)).toBe(true);
    for (const v of ['anthropic/claude-sonnet-5-5', 'Vx3TestVoice0000Ab12', 'Europe/Berlin', '/srv/claw/.openclaw/workspace', 'agent:main:node-1c2d3e4f5a6b',
      'Follow the heartbeat monitor scratch context when provided.', 'hmac-sha256:0123456789abcdef0123456789abcdef', 'bootstrap-extra-files', 'com.example.app.v2.long.identifier.name']) expect(looksLikeSecretValue(v)).toBe(false);
  });

  it('masks config values, marks changed secrets, and records each masked path', () => {
    const { value, secretPaths } = maskConfig({ a: { apiKey: { source: 'file', id: OC_REDACTED } }, b: [OC_REDACTED, 'ok'], 'odd.key': { token: 'x' } }, new Set(['a.apiKey.id']));
    expect(value).toEqual({ a: { apiKey: { source: 'file', id: `${MASK} (changed)` } }, b: [MASK, 'ok'], 'odd.key': { token: MASK } });
    expect(secretPaths).toEqual(['a.apiKey.id', 'b[0]', '["odd.key"].token']);
    expect(fmtPath(['a', 0, 'b-c', 'd e'])).toBe('a[0].b-c["d e"]');
  });

  it('masks credentials in free text and leaves the rest alone', () => {
    expect(maskText('"password":"hunter2", "user":"alice"')).toBe(`"password":"${MASK}", "user":"alice"`);
    expect(maskText('apiKey=sk-' + 'live-abcdefghijklmnop&x=1')).toBe(`apiKey=${MASK}&x=1`);
    expect(maskText('GET https://bob:pw@host.example/x')).toBe(`GET https://${MASK}@host.example/x`);
    expect(maskText('Authorization: Bearer abc.def-ghi_jkl123')).not.toContain('abc.def-ghi_jkl123');
    expect(maskText('node 1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d connected')).toBe(`node ${MASK} connected`);
    expect(maskText('usage inputTokens=1234 token: 42 maxTokens=8192')).toBe('usage inputTokens=1234 token: 42 maxTokens=8192');
    expect(maskText('\u001b[31mred\u001b[0m text')).toBe('red text');
  });
});

describe('small parsers', () => {
  it('finds the JSON a CLI printed', () => {
    expect(parseCliJson('Warning: something\n{"ok":true}\n')).toEqual({ ok: true });
    expect(parseCliJson('{"a":1}\ntrailing words')).toEqual({ a: 1 });
    expect(parseCliJson('"/a/path"\n')).toBe('/a/path');
    expect(parseCliJson('')).toBeUndefined();
    expect(parseCliJson('no json here')).toBeUndefined();
  });

  it('reads versions, durations, log entries and pending requests', () => {
    expect(parseVersion('OpenClaw 2030.4.1 (3928bad)\n')).toBe('2030.4.1');
    expect(parseVersion('\u001b[1mOpenClaw\u001b[0m 2026.10.1-beta.2 (x)')).toBe('2026.10.1-beta.2');
    expect(parseVersion('nothing')).toBeNull();
    expect(formatDuration(235_726)).toBe('2d 17h 28m');
    expect(formatDuration(3_700)).toBe('1h 1m');
    expect(formatDuration(42)).toBe('42s');
    expect(formatLogEntry({ type: 'log', time: '2026-10-10T17:00:01.5Z', level: 'debug', message: 'hi\u0007' })).toBe('2026-10-10 17:00:01 DEBUG hi');
    expect(formatLogEntry({ type: 'meta', file: 'x' })).toBeNull();
    expect(formatLogEntry({ type: 'notice', message: 'Gateway restarted' })).toBe('— Gateway restarted');
    expect(safePending({ requestId: 'r', publicKey: 'k', token: 't', scopes: ['a', { x: 1 }], permissions: { camera: true, x: 'y' } })).toEqual({ requestId: 'r', scopes: ['a'], permissions: { camera: true } });
    expect(safePending('nope')).toEqual({});
  });
});
