import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR } from '../src/config.js';
import { STALE_SCRATCH_MS, makeScratch, sweepStaleScratch } from '../src/lib/tmpSweep.js';

// Scratch folders a run leaves in the temp folder when CodeWorks stops in the middle of it are swept once they are stale.
// cd server && NODE_ENV=test npx vitest run test/tmpSweep.test.ts
describe('sweepStaleScratch', () => {
  const stale = () => new Date(Date.now() - STALE_SCRATCH_MS - 60_000);

  it('removes only stale folders CodeWorks made, and keeps fresh ones and everything a person or a session named that way', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-base-'));
    try {
      const old = (rel: string) => { const t = stale(); fs.utimesSync(path.join(base, rel), t, t); };
      // A real leftover, made as a run makes it.
      const real = path.basename(makeScratch('cw-grade-', base));
      fs.mkdirSync(path.join(base, real, 'inner'));
      fs.writeFileSync(path.join(base, real, 'inner/a.txt'), 'x');
      old(real);
      const fresh = path.basename(makeScratch('cw-grade-', base));
      // Not made by CodeWorks, even with mkdtemp's very shape (the prefix and six letters or digits) and old.
      for (const n of ['cw-grade-notes1', 'cw-grade-abc', 'cw-grade-', 'cw-other-Old123']) { fs.mkdirSync(path.join(base, n)); old(n); }
      // A listed folder that became a stale link is never followed or removed.
      const linked = makeScratch('cw-grade-', base);
      fs.rmSync(linked, { recursive: true });
      fs.symlinkSync(path.join(base, 'cw-other-Old123'), linked);
      fs.lutimesSync(linked, stale(), stale());
      expect(sweepStaleScratch(['cw-grade-'], STALE_SCRATCH_MS, base)).toBe(1);
      expect(fs.readdirSync(base).sort()).toEqual(['cw-grade-', 'cw-grade-abc', 'cw-grade-notes1', 'cw-other-Old123', fresh, path.basename(linked)].sort());
      expect(fs.readdirSync(path.join(base, 'cw-other-Old123'))).toEqual([]);
      expect(sweepStaleScratch(['cw-grade-'], STALE_SCRATCH_MS, path.join(base, 'missing'))).toBe(0);
    } finally { fs.rmSync(base, { recursive: true, force: true }); }
  });

  it('removes a stale leftover holding links without touching what the links point to', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-base-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-outside-'));
    try {
      fs.mkdirSync(path.join(outside, 'dir'));
      fs.writeFileSync(path.join(outside, 'dir/kept.txt'), 'keep');
      fs.writeFileSync(path.join(outside, 'file.txt'), 'keep');
      const left = makeScratch('cw-grade-', base);
      fs.symlinkSync(path.join(outside, 'dir'), path.join(left, 'to-dir'));
      fs.symlinkSync(path.join(outside, 'file.txt'), path.join(left, 'to-file'));
      fs.utimesSync(left, stale(), stale());
      expect(sweepStaleScratch(['cw-grade-'], STALE_SCRATCH_MS, base)).toBe(1);
      expect(fs.existsSync(left)).toBe(false);
      expect(fs.readFileSync(path.join(outside, 'dir/kept.txt'), 'utf8')).toBe('keep');
      expect(fs.readFileSync(path.join(outside, 'file.txt'), 'utf8')).toBe('keep');
    } finally { fs.rmSync(base, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
  });

  it('leaves another feature\'s folders to its own sweep', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sweep-base-'));
    try {
      const theirs = makeScratch('cw-proof-', base);
      fs.utimesSync(theirs, stale(), stale());
      expect(sweepStaleScratch(['cw-grade-'], STALE_SCRATCH_MS, base)).toBe(0);
      expect(fs.existsSync(theirs)).toBe(true);
      expect(sweepStaleScratch(['cw-proof-'], STALE_SCRATCH_MS, base)).toBe(1);
      expect(fs.existsSync(theirs)).toBe(false);
    } finally { fs.rmSync(base, { recursive: true, force: true }); }
  });

  it('never sweeps a temp folder inside CodeWorks\' own data folder', () => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const base = fs.mkdtempSync(path.join(DATA_DIR, 'sweep-in-data-'));
    try {
      const left = makeScratch('cw-grade-', base);
      fs.utimesSync(left, stale(), stale());
      expect(sweepStaleScratch(['cw-grade-'], STALE_SCRATCH_MS, base)).toBe(0);
      expect(fs.existsSync(left)).toBe(true);
    } finally { fs.rmSync(base, { recursive: true, force: true }); }
  });
});
