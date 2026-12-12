import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureSecret, SECRET_WAIT_MS } from '../src/config.js';

// config.ts ensureSecret: the hook key, the proxy secret and the editor key. Every vitest file loads config.ts in its own
// process against the run's one data folder, so at the start of a run many processes make the same secret files at
// once. Before that fix, each wrote its own value over the others', and one could read a file between
// another's create and write and take '' as its key (waitingOnYou.test.ts's mod calls then got 401 on a busy box).

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = path.resolve(HERE, '../src/config.ts');
const TSX = path.resolve(HERE, '../../node_modules/.bin/tsx');

/** Runs `n` processes that each load config.ts (a data folder of their own), wait for one shared moment, then make the
 *  secret `name` in `shared` with the real ensureSecret; gives what each got. */
async function race(n: number, shared: string, name: string): Promise<string[]> {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cwsecret-'));
  const script = path.join(work, 'racer.mts');
  fs.writeFileSync(script, `
const [start, shared, name] = [Number(process.argv[2]), process.argv[3], process.argv[4]];
const { ensureSecret } = await import(${JSON.stringify(CONFIG)});
while (Date.now() < start) { /* the shared moment */ }
process.stdout.write(JSON.stringify(ensureSecret(name, 32, shared)));
`);
  // Late enough that every process has loaded config.ts (a busy box takes seconds to start tsx).
  const start = Date.now() + 6_000;
  const runs = Array.from({ length: n }, (_, i) => new Promise<string>((resolve, reject) => {
    const p = spawn(TSX, [script, String(start), shared, name], {
      env: { PATH: process.env.PATH ?? '', HOME: '/nonexistent-cw-home', CODEWORKS_DATA_DIR: path.join(work, `own-${i}`) },
    });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(JSON.parse(out) as string) : reject(new Error(`racer ${i} exited ${code}: ${err}`))));
  }));
  try { return await Promise.all(runs); } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

describe('a secret file made by several processes at once', () => {
  it('every process gets the same value, the one in the file, and never an empty one', async () => {
    const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'cwshared-'));
    try {
      const got = await race(10, shared, 'hook-token');
      const inFile = fs.readFileSync(path.join(shared, 'hook-token'), 'utf8').trim();
      expect(inFile).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(got).toEqual(Array(10).fill(inFile));
      expect(fs.statSync(path.join(shared, 'hook-token')).mode & 0o777).toBe(0o600);
    } finally { fs.rmSync(shared, { recursive: true, force: true }); }
  }, 60_000);
});

describe('ensureSecret', () => {
  it('makes a 0600 file with a random value once, and reads it back after', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwsecret-'));
    try {
      const v = ensureSecret('k', 32, dir);
      expect(v).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(fs.readFileSync(path.join(dir, 'k'), 'utf8')).toBe(`${v}\n`);
      expect(fs.statSync(path.join(dir, 'k')).mode & 0o777).toBe(0o600);
      expect(ensureSecret('k', 32, dir)).toBe(v);
      fs.writeFileSync(path.join(dir, 'k'), '  kept-as-is \n');
      expect(ensureSecret('k', 32, dir)).toBe('kept-as-is');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('a file another process has made but not yet written is waited for, never taken as an empty key', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwsecret-'));
    try {
      const f = path.join(dir, 'k');
      fs.writeFileSync(f, '');
      // The other process writes its value a moment later (ensureSecret blocks this one meanwhile, so another process).
      spawn('sh', ['-c', 'sleep 0.3; printf "their-value\\n" > "$1"', 'sh', f], { stdio: 'ignore' });
      expect(ensureSecret('k', 32, dir)).toBe('their-value');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it(`a file that stays empty is an error after ${SECRET_WAIT_MS / 1000} s, never an empty key`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwsecret-'));
    try {
      fs.writeFileSync(path.join(dir, 'k'), '\n');
      expect(() => ensureSecret('k', 32, dir)).toThrow(/is empty/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
