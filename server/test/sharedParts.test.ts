import { describe, it, expect, afterEach } from 'vitest';
import { csvCell, csvText } from '../src/lib/csv.js';
import { MAILTO_MAX, mailtoLink } from '../src/lib/mailto.js';
import { momentFor } from '../src/lib/moments.js';
import { memoryReading } from '../src/lib/memoryReading.js';
import { parsePressure } from '../src/services/system.js';
import { maskMessage, readMaskedSession } from '../src/lib/maskedSession.js';
import { makeCtx, putTranscript, userLine, asstLine, type TestCtx } from './testctx.js';

describe('csv and mailto, shared (the rented-server tools re-export them: server/test/homeFeatures/clients/sharedParts.test.ts)', () => {
  it('csvCell quotes what a spreadsheet would run or split', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('-5')).toBe("'-5");
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell(' padded')).toBe('" padded"');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(null)).toBe('');
    expect(csvCell(7)).toBe('7');
  });
  it('csvCell also quotes a formula behind leading whitespace of any kind, and a cell that starts with a line end', () => {
    expect(csvCell(' =SUM(A1)')).toBe("' =SUM(A1)");
    expect(csvCell('\u00a0\u3000+1')).toBe("'\u00a0\u3000+1");
    expect(csvCell('\ufeff@x')).toBe("'\ufeff@x");
    expect(csvCell('\t-2')).toBe("'\t-2");
    expect(csvCell('\n=x')).toBe(`"'\n=x"`);
    expect(csvCell('\rcmd')).toBe(`"'\rcmd"`);
    expect(csvCell('  hello')).toBe('"  hello"');
    expect(csvCell('a=b')).toBe('a=b');
    const ws = ' '.repeat(1_000_000);
    const t0 = performance.now(); csvCell(ws); csvCell(`${ws}x`); expect(performance.now() - t0).toBeLessThan(500);
  });
  it('csvText writes CRLF lines with a closing one', () => {
    expect(csvText([['a', 'b,c'], [1, '=x']])).toBe('a,"b,c"\r\n1,\'=x\r\n');
  });
  it('mailtoLink encodes every part and cuts a long body', () => {
    expect(mailtoLink('a@b.co', 'Hi there', 'one\ntwo')).toBe('mailto:a%40b.co?subject=Hi%20there&body=one%0Atwo');
    const long = mailtoLink('a@b.co', 's', 'x'.repeat(5000));
    expect(long.length).toBeLessThanOrEqual(MAILTO_MAX);
    expect(decodeURIComponent(long)).toContain('…');
  });
});

describe('momentFor', () => {
  const msgs = [
    { ts: 100, role: 'user' },
    { ts: 150, role: 'assistant' },
    { ts: 200, role: 'user' },
    { ts: 250, role: 'notice' },
    { ts: 300, role: 'user' },
  ];
  it('gives the index of the latest owner message at or before the moment', () => {
    expect(momentFor(msgs, 50)).toBe(-1);
    expect(momentFor(msgs, 100)).toBe(0);
    expect(momentFor(msgs, 199)).toBe(0);
    expect(momentFor(msgs, 200)).toBe(2);
    expect(momentFor(msgs, 290)).toBe(2); // the notice and the reply never start a moment
    expect(momentFor(msgs, 10_000)).toBe(4);
  });
  it('lets a moment recorded just before its message still match it, only when asked', () => {
    expect(momentFor(msgs, 195)).toBe(0);
    expect(momentFor(msgs, 195, { skewMs: 10 })).toBe(2);
    expect(momentFor(msgs, 195, { skewMs: -5 })).toBe(0);
  });
  it('copes with an empty list, an unordered one, equal times and a bad time', () => {
    expect(momentFor([], 5)).toBe(-1);
    expect(momentFor([{ ts: 300 }, { ts: 100 }, { ts: 200 }], 250)).toBe(2);
    expect(momentFor([{ ts: 100 }, { ts: 100 }], 100)).toBe(1);
    expect(momentFor(msgs, Number.NaN)).toBe(-1);
    expect(momentFor([{ ts: Number.NaN }], 5)).toBe(-1);
  });
});

describe('memoryReading', () => {
  const MEM = 'MemTotal:       16000000 kB\nMemFree:         1000000 kB\nMemAvailable:    8000000 kB\nSwapTotal:       2000000 kB\nSwapFree:        1500000 kB\n';
  const PSI = 'some avg10=1.50 avg60=0.80 avg300=0.10 total=123\nfull avg10=0.25 avg60=0.10 avg300=0.00 total=45\n';
  it('reads meminfo and pressure through the reader it is given', () => {
    const r = memoryReading((f) => (f === '/proc/meminfo' ? MEM : f === '/proc/pressure/memory' ? PSI : ''), 1234);
    expect(r).toMatchObject({ at: 1234, ok: true, totalKb: 16000000, availableKb: 8000000, usedKb: 8000000, percent: 50, swapPercent: 25 });
    expect(r.pressure).toEqual({ some10: 1.5, full10: 0.25 });
  });
  it('gives a zero reading, never an exception, where the files are missing', () => {
    const r = memoryReading(() => '');
    expect(r.ok).toBe(false);
    expect(r.totalKb).toBe(0);
    expect(r.swapPercent).toBe(0);
    expect(r.pressure).toBeNull();
  });
  it('the real reader works on this box', () => {
    const r = memoryReading();
    expect(r.at).toBeGreaterThan(0);
    expect(typeof r.ok).toBe('boolean');
  });
  it('parsePressure takes a file with only "some", and nothing else', () => {
    expect(parsePressure('some avg10=3.00 avg60=1 avg300=1 total=1\n')).toEqual({ some10: 3, full10: 0 });
    expect(parsePressure('')).toBeNull();
    expect(parsePressure('garbage')).toBeNull();
  });
});

describe('readMaskedSession', () => {
  const ID = '44444444-4444-4444-8444-444444444444';
  const KEY = 'sk-ant-api03-' + 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'.repeat(2);
  let t: TestCtx;
  afterEach(async () => { await t?.cleanup(); });
  it('takes secrets out of messages, step labels and notices, and nothing else', async () => {
    t = makeCtx(['/srv/www']);
    putTranscript(t, '-srv-www-demo', ID,
      userLine(`use this key ${KEY} for the call`, { cwd: '/srv/www/demo' }, '2026-10-01T10:00:00.000Z') +
      asstLine('a1', [
        { type: 'text', text: 'Running it with DB_PASSWORD=hunter2hunter2xx now.' },
        { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: `curl -H "Authorization: Bearer ${KEY}" https://example.com` } },
      ], { input_tokens: 1, output_tokens: 1 }, '2026-10-01T10:00:05.000Z'));
    const r = await readMaskedSession(t.ctx, ID);
    expect(r).not.toBeNull();
    const all = JSON.stringify(r);
    expect(all).not.toContain(KEY);
    expect(all).not.toContain('hunter2hunter2xx');
    expect(r!.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(r!.messages[0].text).toContain('use this key');
    expect(r!.messages[1].tools[0].name).toBe('Bash');
    expect(r!.total).toBe(2);
    // The Conversation window's own view keeps the text and masks the labels.
    const raw = maskMessage({ role: 'user', text: `k ${KEY}`, ts: 1, tools: [{ name: 'Bash', summary: `echo ${KEY}` }] }, false);
    expect(raw.text).toContain(KEY);
    expect(raw.tools[0].summary).not.toContain(KEY);
  });
  it('masks a question\'s header, a notice\'s task and a sent file\'s name, path and caption too', () => {
    const m = maskMessage({
      role: 'assistant', text: 'ok', ts: 1, tools: [],
      asks: [{ question: 'q?', header: `use ${KEY}`, answer: 'a' }],
      notice: { kind: 'helper', title: 't', task: `task ${KEY}` },
      files: [{ tool: 'toolu_1', index: 0, name: `${KEY}.txt`, path: `/home/me/${KEY}/out.txt`, caption: `see ${KEY}` }],
    });
    expect(JSON.stringify(m)).not.toContain(KEY);
    expect(m.files).toHaveLength(1);
    expect(m.asks![0].question).toBe('q?');
    // Not masking the text (the Conversation window's own view) leaves a file's caption alone.
    const raw = maskMessage({ role: 'assistant', text: 'ok', ts: 1, tools: [], files: [{ tool: 't', index: 0, name: 'a', path: '/a', caption: `see ${KEY}` }] }, false);
    expect(raw.files![0].caption).toContain(KEY);
  });
  it('masks a question\'s options too (a label and a description can hold a key); unmasked, the Conversation window keeps them', () => {
    const asks = [{ question: 'q?', answer: 'a', options: [{ label: `use ${KEY}`, description: `the ${KEY} one` }, { label: 'plain' }] }];
    const m = maskMessage({ role: 'assistant', text: 'ok', ts: 1, tools: [], asks });
    expect(JSON.stringify(m)).not.toContain(KEY);
    expect(m.asks![0].options).toHaveLength(2);
    expect(m.asks![0].options![1]).toEqual({ label: 'plain' });
    expect(JSON.stringify(maskMessage({ role: 'assistant', text: 'ok', ts: 1, tools: [], asks }, false))).toContain(KEY);
  });
  it('a limit that is not a number falls back to the default, and the cap holds', async () => {
    t = makeCtx(['/srv/www']);
    putTranscript(t, '-srv-www-demo', ID, userLine('one', {}, '2026-10-01T10:00:00.000Z') + userLine('two', {}, '2026-10-01T10:01:00.000Z'));
    expect((await readMaskedSession(t.ctx, ID, { limit: Number.NaN }))!.messages).toHaveLength(2);
    expect((await readMaskedSession(t.ctx, ID, { limit: Infinity }))!.messages).toHaveLength(2);
    expect((await readMaskedSession(t.ctx, ID, { limit: 1_000_000 }))!.messages).toHaveLength(2);
    expect((await readMaskedSession(t.ctx, ID, { limit: -4 }))!.messages).toHaveLength(1);
  });
  it('answers null for a session with no log and for an id that is not an id', async () => {
    t = makeCtx(['/srv/www']);
    expect(await readMaskedSession(t.ctx, '55555555-5555-4555-8555-555555555555')).toBeNull();
    expect(await readMaskedSession(t.ctx, '../../etc/passwd')).toBeNull();
  });
  it('keeps only the newest messages when limited', async () => {
    t = makeCtx(['/srv/www']);
    let body = '';
    for (let i = 0; i < 6; i++) body += userLine(`message ${i}`, {}, `2026-10-01T10:0${i}:00.000Z`);
    putTranscript(t, '-srv-www-demo', ID, body);
    const r = await readMaskedSession(t.ctx, ID, { limit: 2 });
    expect(r!.messages.map((m) => m.text)).toEqual(['message 4', 'message 5']);
    expect(r!.total).toBe(6);
  });
});
