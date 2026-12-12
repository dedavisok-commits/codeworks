import os from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import historyRoutes from '../src/routes/history.js';
import { findStep, NOT_KNOWN, redact, resultText, shownStep, touchesSecret, WITHHELD, type RawStep } from '../src/services/stepDetail.js';
import { makeCtx, putTranscript, line, asstLine, type TestCtx } from './testctx.js';
import { expectFast } from './helpers/timing.js';
import { parseTaskNotice, parseTranscript, TranscriptAccumulator } from '../src/lib/transcript.js';

// One step opened from the Conversation window. Tool output can hold keys, so nothing goes out unfiltered.

const ID = '11111111-2222-4333-8444-555555555555';
const raw = (over: Partial<RawStep> = {}): RawStep => ({ name: 'Bash', input: { command: 'ls' }, output: 'a.txt\nb.txt', failed: false, done: true, ...over });
const words = ['.ssh', 'rclone.conf', 'app-release.jks', 'service-account.json'];

describe('what a step may show', () => {
  it('a step that touched a key file shows no output at all', () => {
    for (const command of ['cat ~/.ssh/id_rsa', 'cp /x/rclone.conf /tmp/y', 'base64 app-release.jks', 'cat .env', 'grep x .env.production', 'cat server.pem', 'cat /srv/app/credentials.json']) {
      const d = shownStep(raw({ input: { command }, output: 'THE SECRET ITSELF' }), words);
      expect(d.output, command).toBe('');
      expect(d.withheld, command).toBe(WITHHELD);
    }
    expect(shownStep(raw({ name: 'Read', input: { file_path: '/etc/myapp/service-account.json' }, output: '{"k":1}' }), words).withheld).toBe(WITHHELD);
  });

  it('CodeWorks\' own data folder counts however it is spelled, and by its files\' names', () => {
    const home = os.homedir();
    const list = [`${home}/.codeworks`.toLowerCase()];
    for (const t of ['cat ~/.codeworks/x', 'cat $HOME/.codeworks/x', 'cat ${HOME}/.codeworks/x', `cat ${home}/.codeworks/x`, 'ls ~', 'cd ~/.codeworks']) {
      if (t === 'ls ~') expect(touchesSecret(t, list)).toBe(false);
      else expect(touchesSecret(t, list), t).toBe(true);
    }
    for (const t of ['cat .codeworks/hook-auth-header', 'cd ~ && cat .codeworks/password.hash', 'cp .codeworks/google-login.json /x', 'sqlite3 codeworks.db .dump']) expect(touchesSecret(t), t).toBe(true);
    expect(touchesSecret('cat /srv/www/app/.codeworks/task-1.md')).toBe(false);
    expect(touchesSecret('cat .codeworks/notes/a.md')).toBe(false);
  });

  it('a key file is found whatever sits around its name', () => {
    for (const t of ['cat `echo .env`', 'cat <.env', 'x>server.pem', 'a,b,.env', 'cat ".env"', "cat '.env'", 'cat x\\.env', 'cat\n.env\nls', '(cat .env)', 'cat a.key;']) expect(touchesSecret(t, []), JSON.stringify(t)).toBe(true);
  });

  it('every string of the input is searched as written, however deep and whatever JSON would escape', () => {
    const d = shownStep(raw({ name: 'Task', input: { steps: [{ args: ['cat', '"quoted" .env\n'] }] }, output: 'SECRET' }), []);
    expect(d.withheld).toBe(WITHHELD);
    expect(d.output).toBe('');
    expect(shownStep(raw({ input: { command: 'cat\t~/.ssh/config' }, output: 'SECRET' }), words).withheld).toBe(WITHHELD);
  });

  it('names the review found getting through are caught', () => {
    const w = [`${os.homedir()}/.codeworks`.toLowerCase(), `${os.homedir()}/.ssh`.toLowerCase(), `${os.homedir()}/.config/rclone`.toLowerCase(), `${os.homedir()}/.claude/.credentials.json`.toLowerCase()];
    for (const t of ['cat .env.production.local', 'cat .env.local.bak', 'cat config/prod.env', 'cat .envrc', 'cat server.key.bak',
      'cat "$HOME"/.codeworks/x', `cat ~${os.userInfo().username}/.codeworks/x`, 'cat ~/./.codeworks/x', 'cat ~//.codeworks/x', 'cat ~/.ss""h/config',
      'cat ~/.config/rcl*/*', 'cat ~/.claude/.cred*', 'cd ~ && cat .codeworks/*', 'cd ~ && tar c .codeworks | base64']) expect(touchesSecret(t, w), t).toBe(true);
    for (const t of ['cd ~ && cat .codeworks/proxy-secret', 'cat .codeworks/editor-token']) expect(touchesSecret(t), t).toBe(true);
    expect(touchesSecret('cd /srv/www/app && cat .codeworks/task-1.md', w)).toBe(false);
    expect(touchesSecret('ls src/*.ts', w)).toBe(false);
  });

  it('a step run from inside a key folder is withheld, by where the log says it ran', () => {
    expect(shownStep(raw({ input: { command: 'cat *' }, output: 'KEY', cwd: `${os.homedir()}/.ssh` }), [`${os.homedir()}/.ssh`.toLowerCase()]).withheld).toBe(WITHHELD);
  });

  it('a file name that is a key of the input is searched too', () => {
    expect(shownStep(raw({ input: { files: { '/home/x/.ssh/id_rsa': {} } }, output: 'KEY' }), words).withheld).toBe(WITHHELD);
  });

  it('secrets that key-shape masks miss: dumps, pieces, config lines', () => {
    const b64 = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo/YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXo';
    const out = redact([
      '00000000: 2d2d 2d2d 2d42 4547 494e 2052 5341 2050  -----BEGIN RSA P',
      '0000000 026455 026455 042455 043505 047111 051040',
      b64.slice(0, 30), b64.slice(30, 60),
      "define('DB_PASSWORD', 'plainpassword');",
      'machine example.com login me password s3cretword',
      'db.example.com:5432:app:me:s3cretword',
      'me:$apr1$abc$defghijkl',
      'an ordinary line',
      'some-long-kebab-case-name-that-is-not-a-key',
    ].join('\n'));
    for (const leak of ['2d2d', '026455', b64.slice(0, 30), b64.slice(30, 60), 'plainpassword', 's3cretword', '$apr1$']) expect(out, leak).not.toContain(leak);
    expect(out).toContain('an ordinary line');
    expect(out).toContain('some-long-kebab-case-name-that-is-not-a-key');
  });

  it('a long unbroken string in the input takes no time, and neither does a file\'s contents', () => {
    // Quiet box: tens of ms; a quadratic path takes many seconds on every run. The best of up to 5 runs under 4 s
    // (helpers/timing.ts), so a stall on a busy box (load 20 to 50) doesn't fail it.
    expectFast('long unbroken strings', () => {
      expect(touchesSecret('a'.repeat(400_000), words)).toBe(false);
      expect(touchesSecret(`${'data:image/png;base64,'}${'QUJD'.repeat(100_000)}`, words)).toBe(false);
      expect(shownStep(raw({ name: 'Write', input: { file_path: '/x/a.txt', content: 'x/y.z-'.repeat(50_000) } }), words).withheld).toBeUndefined();
    }, 4000);
  });

  it('input built to crawl is no slower for being many strings, or a long field', () => {
    const bad = `a${'.key'.repeat(15_997)}.`;
    // About 0.5 to 1 s on a quiet box (it took 3.5 s once on a loaded one); the crawling it guards against takes minutes on
    // every run. The best of up to 5 runs under 15 s (helpers/timing.ts) tells a stalled box from a slow path.
    expectFast('input built to crawl', () => {
      touchesSecret(bad, []);
      shownStep(raw({ input: { a: Array(15).fill(bad) } }), []);
      shownStep(raw({ input: { command: 'a\n'.repeat(500_000) }, output: '"\n'.repeat(128_000) }), []);
    }, 15_000, 3);
  });

  it('a tool CodeWorks doesn\'t know shows its name and nothing else', () => {
    const d = shownStep(raw({ name: 'mcp__x__run', input: { command: 'ls' }, output: 'anything' }), []);
    expect(d).toEqual({ name: 'mcp__x__run', fields: [], output: '', failed: false, cut: false, withheld: NOT_KNOWN });
  });

  it('depth is counted one way: the deepest string read is the same for every check, and one level on fails closed', () => {
    const nest = (n: number, inner: unknown) => { let v = inner; for (let i = 0; i < n; i++) v = [v]; return v; };
    // Input itself is depth 0, its field 1: eleven arrays on top put the string at 12, the last level read.
    expect(shownStep(raw({ name: 'Task', input: { a: nest(11, 'plain') }, output: 'fine' }), []).output).toBe('fine');
    expect(shownStep(raw({ name: 'Task', input: { a: nest(11, 'cat ~/.ssh/id_rsa') }, output: 'KEY' }), words).withheld).toBe(WITHHELD);
    expect(shownStep(raw({ name: 'Task', input: { a: nest(12, 'plain') }, output: 'KEY' }), []).withheld).toBe(WITHHELD);
    expect(shownStep(raw({ name: 'Task', input: { a: nest(11, 'x'.repeat(70_000)) }, output: 'KEY' }), []).withheld).toBe(WITHHELD);
  });

  it('a file-writing tool\'s text escapes the size limit, not the search', () => {
    expect(shownStep(raw({ name: 'Write', input: { file_path: '/x/run.sh', content: 'cat ~/.ssh/id_rsa' }, output: 'KEY' }), words).withheld).toBe(WITHHELD);
    expect(shownStep(raw({ name: 'Edit', input: { file_path: '/x/run.sh', old_string: 'a', new_string: `${'y '.repeat(100_000)}` }, output: 'edited' }), words).output).toBe('edited');
  });

  it('run from the home folder, a bare .codeworks is CodeWorks\' own', () => {
    expect(shownStep(raw({ input: { command: 'cat .codeworks/foo' }, cwd: os.homedir(), output: 'KEY' }), []).withheld).toBe(WITHHELD);
    expect(shownStep(raw({ input: { command: 'cat .codeworks/foo' }, cwd: '/srv/www/app', output: 'notes' }), []).output).toBe('notes');
  });

  it('a file named process.env is a key file, so a bare process.env hides its step; process.env.FOO does not', () => {
    for (const t of ['cat process.env', 'cat config/process.env', 'grep -rn process.env src']) expect(touchesSecret(t, []), t).toBe(true);
    expect(touchesSecret('echo $NODE_ENV; node -p process.env.FOO', [])).toBe(false);
  });

  it('too many strings to search fails closed', () => {
    expect(shownStep(raw({ name: 'Task', input: { a: Array(6000).fill('x') }, output: 'KEY' }), []).withheld).toBe(WITHHELD);
  });

  it('nothing long or deep gets around the limit', () => {
    const long = `${'x '.repeat(40_000)}; cat ~/.ssh/id_rsa`;
    let deep: unknown = 'cat ~/.ssh/id_rsa';
    for (let i = 0; i < 20; i++) deep = [deep];
    for (const input of [{ a: deep }, { [long]: 1 }]) expect(shownStep(raw({ name: 'Task', input, output: 'KEY' }), words).withheld).toBe(WITHHELD);
    expect(shownStep(raw({ name: 'Write', input: { content: [{ command: long }] }, output: 'KEY' }), words).withheld).toBe(WITHHELD);
    expect(shownStep(raw({ name: 'Edit', input: { new_string: { x: long } }, output: 'KEY' }), words).withheld).toBe(WITHHELD);
    expect(shownStep(raw({ input: { command: 'ls' }, cwd: `/${'x'.repeat(70_000)}`, output: 'KEY' }), words).withheld).toBe(WITHHELD);
  });

  it('a file shown with line numbers or by grep is read for what the line says', () => {
    for (const l of ['12-password hunter2xyz', 'conf/db.txt:12:password hunter2xyz', 'conf/db.txt-12-password hunter2xyz', 'conf/db.txt:password hunter2xyz', '     1  password hunter2xyz', '  1 | password hunter2xyz',
      '     1→localhost:5432:db:me:hunter2xyz\r', '     1→    localhost:5432:db:me:hunter2xyz']) expect(redact(l), JSON.stringify(l)).not.toContain('hunter2xyz');
    expect(redact('conf/db.txt:12:me:$apr1$abc$defghijkl')).not.toContain('$apr1$');
    for (const l of ['     1→localhost:5432:db:me:hunter2xyz', '     7→password hunter2xyz', '1:localhost:5432:db:me:hunter2xyz', '3\tlocalhost:5432:db:me:hunter2xyz']) expect(redact(l), l).not.toContain('hunter2xyz');
    expect(touchesSecret('cat ~/.pgpass', [])).toBe(true);
    expect(touchesSecret('cat /var/www/.htpasswd', [])).toBe(true);
    expect(touchesSecret('cat /root/.my.cnf', [])).toBe(true);
  });

  it('passwords in XML and spaced dumps', () => {
    for (const [l, leak] of [['    <password>hunter2xyz</password>', 'hunter2xyz'], ['<property name="password" value="hunter2xyz"/>', 'hunter2xyz'], ['<add key="ApiKey" value="abcdef123"/>', 'abcdef123'],
      ['2d 2d 2d 2d 2d 42 45 47 49 4e', '2d 2d'], ['admin:rqXexS6ZhobKA', 'rqXexS6ZhobKA']]) expect(redact(l), l).not.toContain(leak);
  });

  it('ordinary output stays: paths, branches, names, error words', () => {
    for (const l of ['/srv/www/webapp/server/src', '/srv/www/test1/server2/src', 'remotes/origin/question-cards', 'ConversationWindowComponentName', 'Password is required', 'password reset failed', 'web/src/win/views.tsx(12,5): error TS2345: not assignable', ' ✓ test/stepDetail.test.ts (20 tests) 900ms']) expect(redact(l), l).toBe(l);
  });

  it('a bare run of hex goes whatever its length, a key of 64 digits looks just like a sha256; so do pieces of mixed alphabets', () => {
    for (const n of [20, 32, 40, 64]) expect(redact('a1b2c3d4'.repeat(10).slice(0, n)), String(n)).not.toContain('a1b2');
    for (const l of ['abcdefgh2345ijklmnop6789qrst', 'QUJDREVGSElKS0xNTk9QUVJTVFVW==', '/abc123def456ghi789jkl012', 'dYWVo/YWJjZGVmZ2hpamtsbW5vcHFy', '.abc123def456ghi789jkl012', './abc123def456ghi789jkl012']) expect(redact(l), l).not.toContain(l);
  });

  it('input too long to search withholds the step, a key file past the cut can\'t hide; a file\'s own new text doesn\'t', () => {
    const long = `echo ${'x '.repeat(40_000)}; cat ~/.ssh/id_rsa`;
    expect(shownStep(raw({ input: { command: long }, output: 'KEY' }), words).withheld).toBe(WITHHELD);
    expect(shownStep(raw({ name: 'Task', input: { steps: [{ arg: long }] }, output: 'KEY' }), words).withheld).toBe(WITHHELD);
    expect(shownStep(raw({ name: 'Write', input: { file_path: '/x/a.txt', content: 'y '.repeat(100_000) }, output: 'wrote it' }), words).output).toBe('wrote it');
    expect(shownStep(raw({ name: 'Edit', input: { file_path: '/x/a.txt', old_string: 'y '.repeat(100_000), new_string: 'z' }, output: 'edited' }), words).output).toBe('edited');
    // The exemption goes by the tool as well as the field's name: any other tool's "content" is just more input.
    expect(shownStep(raw({ name: 'Task', input: { content: long }, output: 'KEY' }), words).withheld).toBe(WITHHELD);
    expect(shownStep(raw({ name: 'Bash', input: { command: 'ls', content: long }, output: 'KEY' }), words).withheld).toBe(WITHHELD);
  });

  it('a line built to make the masks crawl takes no time', () => {
    let d!: ReturnType<typeof shownStep>;
    // The best of up to 5 runs under 4 s (helpers/timing.ts): quiet box tens of ms, a crawling mask takes minutes on every run.
    expectFast('masks on a long line', () => { d = shownStep(raw({ output: 'docker login '.repeat(30_000) }), []); }, 4000);
    expect(d.output).not.toContain('docker login');
  });

  it('a project\'s own notes and ordinary files are not key files', () => {
    for (const t of ['cat .codeworks/task-1.md', 'src/environment.ts', 'env.example', 'keyboard.ts', 'web/src/secretary.tsx', 'npm test']) expect(touchesSecret(t, []), t).toBe(false);
  });

  it('what looks like a key is masked, wherever it sits in the output', () => {
    const k = 'sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ';
    const pem = '-----BEGIN RSA PRIVATE ' + 'KEY-----\nMIIEpAIBAAKCAQEAabcdefghijklmnopqrstuvwxyz0123456789\n-----END RSA PRIVATE KEY-----';
    const out = redact(`ok line\nAPI_KEY=${k}\nexport TOKEN=abc123def456ghi789\nAuthorization: Bearer ${k}\n${pem}\nmysql -u root -phunter2pass db\nplain end`);
    expect(out).not.toContain(k);
    expect(out).not.toContain('abc123def456ghi789');
    expect(out).not.toContain('MIIEpAIBAAKCAQEA');
    expect(out).not.toContain('hunter2pass');
    expect(out).toContain('ok line');
    expect(out).toContain('plain end');
  });

  it('a command\'s own words are masked as well as its output', () => {
    const d = shownStep(raw({ input: { command: 'curl -H "Authorization: Bearer abcdefghijklmnop12345678" https://x.test' } }), []);
    expect(d.fields[0].value).not.toContain('abcdefghijklmnop12345678');
  });

  it('a file\'s new contents never go out, only the named fields', () => {
    const d = shownStep(raw({ name: 'Write', input: { file_path: '/x/a.txt', content: 'THE WHOLE FILE' } }), []);
    expect(JSON.stringify(d)).not.toContain('THE WHOLE FILE');
    expect(d.fields).toEqual([{ label: 'File', value: '/x/a.txt' }]);
  });

  it('a long output is cut to whole lines, says so, and keeps both ends', () => {
    const lines = Array.from({ length: 2000 }, (_, i) => `line number ${i} of this long output`);
    const d = shownStep(raw({ output: lines.join('\n') }), []);
    expect(d.cut).toBe(true);
    expect(d.output.length).toBeLessThanOrEqual(16_010);
    expect(d.output.startsWith('line number 0 ')).toBe(true);
    expect(d.output.endsWith('line number 1999 of this long output')).toBe(true);
    for (const l of d.output.split('\n')) expect(l === '…' || lines.includes(l), l).toBe(true);
  });

  it('one enormous line goes whole: half a key can\'t survive a cut', () => {
    const d = shownStep(raw({ output: `start\n${'A1b2'.repeat(5000)}\nend` }), []);
    expect(d.output).not.toContain('A1b2A1b2');
    expect(d.output).toContain('end');
  });

  it('a picture in a result counts for a word', () => {
    expect(resultText([{ type: 'text', text: 'hello' }, { type: 'image', source: {} }])).toBe('hello\n[a picture]');
    expect(resultText('plain')).toBe('plain');
    expect(resultText(null)).toBe('');
  });
});

describe('finding a step in a log', () => {
  let t: TestCtx;
  afterEach(async () => { await t?.cleanup(); });
  const use = (id: string, name = 'Bash', input: unknown = { command: 'npm test' }, extra: object = {}) => line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] }, ...extra });
  const res = (id: string, content: unknown, is_error = false, extra: object = {}) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] }, ...extra });

  it('finds the main thread\'s step with its result, not a helper\'s or a request copy', async () => {
    t = makeCtx();
    const f = putTranscript(t, 'p', ID, [
      use('x', 'Bash', { command: 'helper' }, { isSidechain: true }), res('x', 'helper output', false, { isSidechain: true }),
      line({ type: 'api-request-blob', message: { content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'copy' } }] } }),
      use('a'), res('a', 'FAIL 3 tests', true),
      use('b'),
    ].join(''));
    expect(await findStep(f, 'x')).toBeNull();
    expect(await findStep(f, 'a')).toMatchObject({ name: 'Bash', input: { command: 'npm test' }, output: 'FAIL 3 tests', failed: true, done: true });
    expect(await findStep(f, 'b')).toMatchObject({ done: false, output: '' });
    expect(await findStep(f, 'nope')).toBeNull();
  });

  it('GET /api/history/:id/step filters, is never cached, and reads only by the tool call\'s id', async () => {
    t = makeCtx();
    putTranscript(t, 'p', ID, [
      use('toolu_ok', 'Bash', { command: 'printenv' }), res('toolu_ok', 'PATH=/bin\nAWS_SECRET_ACCESS_KEY=' + 'abcdefghijklmnopqrstuvwxyz0123456789ABCD'),
      use('toolu_key', 'Read', { file_path: '/home/x/.ssh/id_rsa' }), res('toolu_key', 'KEY MATERIAL'),
    ].join(''));
    const a = await buildApp(t.ctx, [historyRoutes]);
    try {
      const get = (url: string) => a.inject({ method: 'GET', url, headers: { cookie: t.cookie } });
      const ok = await get(`/api/history/${ID}/step?tool=toolu_ok`);
      expect(ok.statusCode, ok.body).toBe(200);
      expect(ok.headers['cache-control']).toBe('no-store');
      expect(ok.json().output).toContain('PATH=/bin');
      expect(ok.body).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789ABCD');
      const key = await get(`/api/history/${ID}/step?tool=toolu_key`);
      expect(key.json().withheld).toBe(WITHHELD);
      expect(key.body).not.toContain('KEY MATERIAL');
      expect((await get(`/api/history/${ID}/step?tool=../../etc/passwd`)).statusCode).toBe(400);
      expect((await get(`/api/history/not-a-uuid/step?tool=a`)).statusCode).toBe(400);
      expect((await get(`/api/history/${ID}/step?tool=missing`)).statusCode).toBe(404);
      expect((await a.inject({ method: 'GET', url: `/api/history/${ID}/step?tool=toolu_ok` })).statusCode).toBe(401);
    } finally { await a.close(); }
  });

  it('a helper\'s result in a notice goes out masked', async () => {
    t = makeCtx();
    const k = 'sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ';
    putTranscript(t, 'p', ID, [
      line({ type: 'user', message: { role: 'user', content: 'hello' }, timestamp: '2026-10-10T01:00:00.000Z' }),
      use('toolu_l', 'Bash', { command: `curl -H "x: Bearer ${k}" https://x.test` }),
      line({ type: 'user', message: { role: 'user', content: `<task-notification>\n<status>completed</status>\n<summary>Agent "x" finished</summary>\n<result>found API_KEY=${k}</result>\n</task-notification>` }, timestamp: '2026-10-10T01:00:01.000Z' }),
      line({ type: 'user', message: { role: 'user', content: `<task-notification>\n<summary>Found API_KEY=${k} in the log</summary>\n</task-notification>` }, timestamp: '2026-10-10T01:00:00.500Z' }),
    ].join(''));
    const a = await buildApp(t.ctx, [historyRoutes]);
    try {
      const r = await a.inject({ method: 'GET', url: `/api/history/${ID}?notices=1`, headers: { cookie: t.cookie } });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.body).not.toContain(k);
      expect(r.json().messages.some((m: { notice?: { title: string } }) => m.notice?.title === 'Agent "x" finished')).toBe(true);
      expect(r.json().messages.some((m: { notice?: { title: string } }) => m.notice?.title.startsWith('Found'))).toBe(true);
      const plain = await a.inject({ method: 'GET', url: `/api/history/${ID}`, headers: { cookie: t.cookie } });
      expect(plain.body).not.toContain(k);
      expect(plain.json().messages.some((m: { role: string }) => m.role === 'notice')).toBe(false);
    } finally { await a.close(); }
  });
});

describe('what the log says about questions, failures and notices', () => {
  const ask = (id: string, questions: unknown[]) => asstLine(`m-${id}`, [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions } }]);
  const answered = (id: string, answers: Record<string, string>) => line({ type: 'user', toolUseResult: { answers }, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
  const Q = { question: 'Which color?', header: 'Color', options: [{ label: 'Red' }] };

  it('a question keeps its options, cut to at most 8 with short text (a kept decision lists the ones not chosen)', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ label: `Option ${i}`.padEnd(300, 'x'), description: 'd'.repeat(500) }));
    const p = parseTranscript(ask('a', [{ question: 'Which?', options: [...many, { nolabel: true }] }]));
    const o = p.messages[0].asks![0].options!;
    expect(o).toHaveLength(8);
    expect(o[0].label).toHaveLength(200);
    expect(o[0].description).toHaveLength(400);
    expect(parseTranscript(ask('b', [{ question: 'No options' }])).messages[0].asks).toEqual([{ question: 'No options' }]);
  });

  it('a question keeps its answer', () => {
    const p = parseTranscript(ask('a', [Q]) + answered('a', { 'Which color?': 'Red' }));
    expect(p.messages[0].asks).toEqual([{ question: 'Which color?', header: 'Color', options: [{ label: 'Red' }], answer: 'Red' }]);
  });

  it('a question closed without an answer says so, and an open one says neither', () => {
    const closed = line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'declined', is_error: true }] } });
    expect(parseTranscript(ask('a', [Q]) + closed).messages[0].asks).toEqual([{ question: 'Which color?', header: 'Color', options: [{ label: 'Red' }], declined: true }]);
    expect(parseTranscript(ask('a', [Q])).messages[0].asks).toEqual([{ question: 'Which color?', header: 'Color', options: [{ label: 'Red' }] }]);
  });

  it('a declined question is no failed step, and a failed command is', () => {
    const failed = line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c', content: 'Exit code 1', is_error: true }] } });
    const p = parseTranscript(asstLine('m', [{ type: 'tool_use', id: 'c', name: 'Bash', input: { command: 'false' } }]) + failed);
    expect(p.messages[0].tools[0]).toMatchObject({ id: 'c', failed: true });
    const closed = line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'no', is_error: true }] } });
    expect(parseTranscript(ask('a', [Q]) + closed).messages[0].tools[0].failed).toBeUndefined();
  });

  it('a helper\'s result in its sidechain marks nothing on the main thread', () => {
    const side = line({ type: 'user', isSidechain: true, message: { content: [{ type: 'tool_result', tool_use_id: 'c', is_error: true }] } });
    expect(parseTranscript(asstLine('m', [{ type: 'tool_use', id: 'c', name: 'Bash', input: {} }]) + side).messages[0].tools[0].failed).toBeUndefined();
  });

  it('notices come only when asked for, once each, in their place', () => {
    const note = '<task-notification>\n<status>completed</status>\n<summary>Agent "Fix it" finished</summary>\n<result>done</result>\n</task-notification>';
    const log = line({ type: 'user', message: { role: 'user', content: 'hi' } })
      + line({ type: 'attachment', attachment: { type: 'queued_command', prompt: note, commandMode: 'task-notification', origin: { kind: 'task-notification' } } })
      + line({ type: 'user', origin: { kind: 'task-notification' }, message: { role: 'user', content: note } })
      + line({ type: 'system', subtype: 'compact_boundary', compactMetadata: { trigger: 'auto' }, timestamp: '2026-10-10T02:00:00.000Z' });
    expect(parseTranscript(log).messages.map((m) => m.role)).toEqual(['user']);
    const acc = new TranscriptAccumulator({ keepMessages: true, notices: true }).feedAll(log);
    expect(acc.messages.map((m) => m.notice?.title ?? m.role)).toEqual(['user', 'Agent "Fix it" finished', 'Claude compacted the conversation here (automatically)']);
    expect(acc.compactions).toHaveLength(1);
  });

  it('two runs that say the same words are two notices', () => {
    const note = (id: string) => line({ type: 'user', message: { role: 'user', content: `<task-notification>\n<task-id>${id}</task-id>\n<summary>Agent "x" finished</summary>\n</task-notification>` } });
    const acc = new TranscriptAccumulator({ keepMessages: true, notices: true }).feedAll(note('a') + note('b') + note('a'));
    expect(acc.messages).toHaveLength(2);
  });

  it('a notice is read only from its own tags', () => {
    expect(parseTaskNotice('hello')).toBeNull();
    expect(parseTaskNotice('<task-notification>no summary</task-notification>')).toBeNull();
    expect(parseTaskNotice('<task-notification><summary>  A   B </summary></task-notification>')).toEqual({ kind: 'helper', title: 'A B' });
  });
});

