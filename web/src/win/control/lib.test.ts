import { describe, it, expect } from 'vitest';
import { suggestPatchName,
  barColor, buildMcpAdd, certTone, childPath, containerPaths, diffKind, fmtAgo, fmtBytes, fmtDuration, fmtLoad, fmtUptime, groupBySource, isSecretKey,
  leafCount, loadTone, logLevel, matchText, mcpRemoveBody, modeLabel, pairingDetails, pairingLabel, parseEtime, parseWhen, prettyPath, searchJson,
  serviceDot, sha256Hex, shownValue, snapshotRemoveCommand, snapshotTone, splitArgs, usageTone, warningLines, type McpForm,
} from './lib';

describe('formatting', () => {
  it('bytes, 1024-based; strings pass through', () => {
    expect(fmtBytes(0)).toBe('0 B');
    expect(fmtBytes(1536)).toBe('1.5 KB');
    expect(fmtBytes(20 * 1024 ** 3)).toBe('20 GB');
    expect(fmtBytes(15.5 * 1024 ** 3)).toBe('16 GB');
    expect(fmtBytes(1.25 * 1024 ** 4)).toBe('1.3 TB');
    expect(fmtBytes('98G')).toBe('98G');
    expect(fmtBytes(null)).toBe('—');
    expect(fmtBytes(-1)).toBe('—');
    expect(fmtBytes(NaN)).toBe('—');
  });
  it('durations and uptimes (seconds or ps elapsed time)', () => {
    expect(fmtDuration(45)).toBe('45s');
    expect(fmtDuration(12 * 60 + 5)).toBe('12m');
    expect(fmtDuration(3 * 3600 + 12 * 60)).toBe('3h 12m');
    expect(fmtDuration(5 * 86400 + 3 * 3600 + 59)).toBe('5d 3h');
    expect(fmtDuration(2 * 86400)).toBe('2d');
    expect(parseEtime('2-03:04:05')).toBe(2 * 86400 + 3 * 3600 + 4 * 60 + 5);
    expect(parseEtime('04:05')).toBe(245);
    expect(parseEtime('11:04:05')).toBe(11 * 3600 + 245);
    expect(parseEtime('yesterday')).toBeNull();
    expect(fmtUptime('2-03:04:05')).toBe('2d 3h');
    expect(fmtUptime(3700)).toBe('1h 1m');
    expect(fmtUptime('since boot')).toBe('since boot');
    expect(fmtUptime(null)).toBe('—');
  });
  it('reads moments in the formats this server tools print', () => {
    const at = Date.UTC(2026, 9, 10, 16, 58, 2);
    expect(parseWhen('2026-10-10 18:58:02 +0200')).toBe(at); // lvs lv_time
    expect(parseWhen('2026-10-10T16:58:02Z')).toBe(at);
    expect(parseWhen(at)).toBe(at);
    expect(parseWhen(at / 1000)).toBe(at); // epoch seconds
    expect(parseWhen(String(at / 1000))).toBe(at);
    expect(parseWhen('Sat 2026-10-10 16:58:02 UTC')).toBe(at); // systemd
    expect(parseWhen('')).toBeNull();
    expect(parseWhen('n/a')).toBeNull();
    expect(parseWhen(0)).toBeNull();
    expect(parseWhen(null)).toBeNull();
  });
  it('relative times', () => {
    const now = 1_800_000_000_000;
    expect(fmtAgo(now - 10_000, now)).toBe('just now');
    expect(fmtAgo(now - 5 * 60_000, now)).toBe('5m ago');
    expect(fmtAgo(now - 3 * 3600_000, now)).toBe('3h ago');
    expect(fmtAgo(now - 3 * 86400_000, now)).toBe('3d ago');
    expect(fmtAgo(now + 10 * 60_000, now)).toBe('in 10m');
    expect(fmtAgo(null, now)).toBe('');
  });
  it('load averages', () => {
    expect(fmtLoad([0.421, 0.38, 0.3])).toBe('0.42 · 0.38 · 0.30');
    expect(fmtLoad([])).toBe('—');
    expect(fmtLoad(undefined)).toBe('—');
  });
});

describe('levels', () => {
  it('fill levels, snapshots, certificates and load', () => {
    expect(usageTone(50)).toBe('success');
    expect(usageTone(70)).toBe('warning');
    expect(usageTone(90)).toBe('danger');
    expect(snapshotTone(69.9)).toBe('success');
    expect(snapshotTone(70)).toBe('warning'); // snap prints WARNING
    expect(snapshotTone(80)).toBe('danger'); // critical from 80%
    expect(certTone(13)).toBe('danger');
    expect(certTone(14)).toBe('warning');
    expect(certTone(30)).toBe('success');
    expect(certTone(-2)).toBe('danger');
    expect(loadTone(2, 8)).toBe('success');
    expect(loadTone(6, 8)).toBe('warning');
    expect(loadTone(9, 8)).toBe('danger');
    expect(loadTone(1, 0)).toBe('success');
    expect(barColor('danger')).toBe('error');
    expect(barColor('warning')).toBe('warning');
  });
  it('service dots and permission modes', () => {
    expect(serviceDot('active')).toBe('ok');
    expect(serviceDot('active (running)')).toBe('ok');
    expect(serviceDot('failed')).toBe('bad');
    expect(serviceDot('activating (start)')).toBe('busy');
    expect(serviceDot('inactive')).toBe('off');
    expect(serviceDot(undefined)).toBe('off');
    expect(modeLabel('auto')).toBe('Auto');
    expect(modeLabel('default')).toBe('Ask me first');
    expect(modeLabel('somethingNew')).toBe('somethingNew');
    expect(modeLabel(undefined)).toMatch(/Not set/);
  });
});

describe('lists', () => {
  it('matches text case-insensitively; empty query matches all', () => {
    expect(matchText('', 'x')).toBe(true);
    expect(matchText('HOOK', 'hookify', undefined)).toBe(true);
    expect(matchText('zzz', 'hookify', null)).toBe(false);
  });
  it('groups by source in the given order, unknown sources last, names sorted', () => {
    const g = groupBySource([
      { name: 'b', source: 'plugin' }, { name: 'A', source: 'user' }, { name: 'a2', source: 'plugin' }, { name: 'z', source: 'weird' }, { name: 'c', source: 'user' },
    ], ['user', 'project', 'plugin']);
    expect(g.map((x) => x.source)).toEqual(['user', 'plugin', 'weird']);
    expect(g[0].items.map((x) => x.name)).toEqual(['A', 'c']);
    expect(g[1].items.map((x) => x.name)).toEqual(['a2', 'b']);
  });
});

describe('connectors', () => {
  it('splits command lines like a shell, without expanding anything', () => {
    expect(splitArgs('npx -y @modelcontextprotocol/server-memory')).toEqual(['npx', '-y', '@modelcontextprotocol/server-memory']);
    expect(splitArgs(`node "/srv/my app/server.js" --name 'a b' x\\ y`)).toEqual(['node', '/srv/my app/server.js', '--name', 'a b', 'x y']);
    expect(splitArgs('cmd "" \'\'')).toEqual(['cmd', '', '']);
    expect(splitArgs('echo "a \\"q\\" $HOME"')).toEqual(['echo', 'a "q" $HOME']);
    expect(splitArgs("echo '$(rm -rf /)'")).toEqual(['echo', '$(rm -rf /)']);
    expect(splitArgs('  ')).toEqual([]);
    expect(() => splitArgs('node "unclosed')).toThrow(/quote/);
  });

  const base: McpForm = { name: 'memory', scope: 'user', type: 'stdio', commandLine: 'npx -y srv', url: '', env: [], headers: [], project: '/srv/www/webapp' };
  it('builds a stdio add body with env (empty rows skipped), never a project for user scope', () => {
    const r = buildMcpAdd({ ...base, env: [{ name: 'API_KEY', value: 's3cret' }, { name: '', value: '' }] });
    expect(r).toEqual({ ok: true, body: { op: 'add', name: 'memory', scope: 'user', type: 'stdio', command: 'npx', args: ['-y', 'srv'], env: { API_KEY: 's3cret' } } });
  });
  it('builds an http add body with headers and a project for local scope', () => {
    const r = buildMcpAdd({ ...base, scope: 'local', type: 'http', url: ' https://mcp.example.com/mcp ', headers: [{ name: 'Authorization', value: 'Bearer x' }] });
    expect(r).toEqual({ ok: true, body: { op: 'add', name: 'memory', scope: 'local', type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer x' }, project: '/srv/www/webapp' } });
  });
  it('refuses bad input with a reason', () => {
    const bad = (f: Partial<McpForm>) => { const r = buildMcpAdd({ ...base, ...f }); return r.ok ? '' : r.error; };
    expect(bad({ name: '' })).toMatch(/Name/);
    expect(bad({ name: 'has space' })).toMatch(/Name/);
    expect(bad({ name: '-dash-first' })).toMatch(/Name/);
    expect(bad({ commandLine: '   ' })).toMatch(/Command/);
    expect(bad({ commandLine: 'node "x' })).toMatch(/quote/);
    expect(bad({ env: [{ name: '1BAD', value: 'x' }] })).toMatch(/not valid/);
    expect(bad({ env: [{ name: 'A', value: '1' }, { name: 'A', value: '2' }] })).toMatch(/twice/);
    expect(bad({ env: [{ name: 'A', value: 'line\nbreak' }] })).toMatch(/line breaks/);
    expect(bad({ type: 'sse', url: 'not a url' })).toMatch(/URL/);
    expect(bad({ type: 'http', url: 'ftp://x.example' })).toMatch(/http/);
    expect(bad({ type: 'http', url: 'https://user:pw@x.example/mcp' })).toMatch(/header/);
    expect(bad({ type: 'http', url: 'https://x.example', headers: [{ name: 'X-Key', value: '1' }, { name: 'x-key', value: '2' }] })).toMatch(/twice/);
    expect(bad({ type: 'http', url: 'https://x.example', headers: [{ name: 'Bad Header', value: '1' }] })).toMatch(/not valid/);
    expect(bad({ scope: 'global' as McpForm['scope'] })).toMatch(/scope/);
    expect(bad({ scope: 'local', project: '' })).toMatch(/project/);
    expect(bad({ scope: 'project', project: '   ' })).toMatch(/project/);
  });
  it('remove body names the server, its scope and its project', () => {
    expect(mcpRemoveBody({ name: 'm', scope: 'project', type: 'stdio', envNames: [], headerNames: [], project: '/srv/x' })).toEqual({ op: 'remove', name: 'm', scope: 'project', project: '/srv/x' });
    expect(mcpRemoveBody({ name: 'm', scope: 'user', type: 'http', envNames: [], headerNames: [] })).toEqual({ op: 'remove', name: 'm', scope: 'user' });
  });
});

describe('snapshots', () => {
  it('builds the lvremove command for snap-* volumes only', () => {
    expect(snapshotRemoveCommand('snap-20261010-1158')).toBe('sudo lvremove ubuntu-vg/snap-20261010-1158');
    expect(snapshotRemoveCommand('snap-20261010-1158', 'other-vg')).toBe('sudo lvremove other-vg/snap-20261010-1158');
    expect(snapshotRemoveCommand('ubuntu-lv')).toBeNull(); // never the root volume
    expect(snapshotRemoveCommand('snap-x; rm -rf /')).toBeNull();
    expect(snapshotRemoveCommand('snap-x', 'vg; reboot')).toBeNull();
    expect(snapshotRemoveCommand('')).toBeNull();
  });
});

describe('text output', () => {
  it('classifies diff lines', () => {
    expect(['--- a', '+++ b', '@@ -1 +1 @@', '+x', '-y', ' z'].map(diffKind)).toEqual(['meta', 'meta', 'hunk', 'add', 'del', 'ctx']);
  });
  it('finds a log line level', () => {
    expect(logLevel('2026-10-10 ERROR gateway: boom')).toBe('error');
    expect(logLevel('[warn] slow reply')).toBe('warn');
    expect(logLevel('{"level":50,"msg":"x"}')).toBe('error');
    expect(logLevel('{"level":40,"msg":"x"}')).toBe('warn');
    expect(logLevel('{"level":20,"msg":"x"}')).toBe('debug');
    expect(logLevel('{"level":30,"msg":"error words inside"}')).toBe('info');
    expect(logLevel('listening on 18789')).toBe('info');
  });
  it('pulls WARNING lines out of command output', () => {
    expect(warningLines('Created snap-1\nWARNING: snap-0 is 75% full (of 20g). Tell the owner\n')).toEqual(['WARNING: snap-0 is 75% full (of 20g). Tell the owner']);
    expect(warningLines(undefined)).toEqual([]);
  });
});

describe('secrets', () => {
  it('recognises secret-looking keys', () => {
    for (const k of ['password', 'apiKey', 'api_key', 'token', 'botToken', 'clientSecret', 'Authorization', 'privateKey', 'cookie', 'key']) expect(isSecretKey(k), k).toBe(true);
    for (const k of ['port', 'host', 'mode', 'maxTokensPerReply', 'keyboard', 'name', 'bypassPermissions']) expect(isSecretKey(k), k).toBe(false);
  });
  it('masks secret values for display, keeps the rest', () => {
    expect(shownValue('token', 'abc')).toEqual({ text: '••••', masked: true });
    expect(shownValue('anything', '••••')).toEqual({ text: '••••', masked: true });
    expect(shownValue('port', 18789)).toEqual({ text: '18789', masked: false });
    expect(shownValue('mode', 'local')).toEqual({ text: 'local', masked: false });
    expect(shownValue('token', '')).toEqual({ text: '', masked: false });
  });
  it('shows pairing requests without secrets or codes', () => {
    const req = { requestId: 'r1', displayName: 'Demo Phone 9', platform: 'android', token: 'SECRET', pairingCode: '123456', publicKey: 'abc', nested: { a: 1 } };
    expect(pairingLabel(req)).toBe('Demo Phone 9');
    const d = pairingDetails(req);
    expect(d).toEqual([['requestId', 'r1'], ['platform', 'android']]);
    expect(JSON.stringify(d)).not.toMatch(/SECRET|123456/);
    expect(pairingLabel({})).toBe('Unnamed request');
  });
});

describe('JSON tree helpers', () => {
  const cfg = { gateway: { port: 18789, auth: { token: '••••' }, 'a/b': 1 }, agents: [{ name: 'helper' }], mode: 'local' };
  it('paths are unambiguous and print nicely', () => {
    expect(childPath('', 'gateway')).toBe('/gateway');
    expect(childPath('/gateway', 'a/b')).toBe('/gateway/a~1b');
    expect(prettyPath('/gateway/a~1b')).toBe('gateway.a/b');
    expect(prettyPath('/agents/0/name')).toBe('agents[0].name');
    expect(prettyPath('')).toBe('(root)');
  });
  it('lists containers for Expand all and counts leaves', () => {
    expect([...containerPaths(cfg)].sort()).toEqual(['', '/agents', '/agents/0', '/gateway', '/gateway/auth'].sort());
    expect(leafCount(cfg)).toBe(5);
    expect(leafCount(3)).toBe(1);
  });
  it('search hits keys and values, opens the way, never matches secrets', () => {
    const r = searchJson(cfg, 'HELPER');
    expect([...r.hits]).toEqual(['/agents/0/name']);
    expect([...r.open].sort()).toEqual(['', '/agents', '/agents/0']);
    expect([...searchJson(cfg, 'port').hits]).toEqual(['/gateway/port']);
    expect(searchJson(cfg, '••').hits.size).toBe(0);
    expect(searchJson({ apiKey: 'leaky-value' }, 'leaky').hits.size).toBe(0);
    expect(searchJson(cfg, '').hits.size).toBe(0);
  });
});

describe('file versions', () => {
  it('sha256 hex of the UTF-8 text', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('suggestPatchName (notes/config/patches/NN-<name>.json5)', () => {
  it("uses the patch's first comment, else its keys", () => {
    expect(suggestPatchName("// Heartbeat: deliver errands via notify\n{ hooks: {} }")).toBe('heartbeat-deliver-errands-via');
    expect(suggestPatchName("{ agents: { defaults: { userTimezone: 'Europe/Berlin' } } }")).toBe('agents-defaults-usertimezone');
    expect(suggestPatchName('')).toBe('patch');
  });
});
