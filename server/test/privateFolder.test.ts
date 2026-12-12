import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LEAVE_AS_IS, keepCodeworksPrivate, leftAsIs } from '../src/lib/privateFolder.js';
import { safeUploadDir } from '../src/routes/v2.js';
import { record } from '../src/lib/boardHistory.js';
import { IN_CLEAN_SOURCE } from './edition.js';
import { profile } from '../src/profile/index.js';

// A project's .codeworks folder is made readable only by the owner's account whenever CodeWorks makes it or writes into
// it (the feature "Keep notes and uploads readable only by you"); the assistant's project folder (the profile's) is left exactly as it is.

let root: string;
let proj: string;
let umask: number;
const modeOf = (p: string) => fs.lstatSync(p).mode & 0o7777;
const open = (p: string, mode = 0o755) => { fs.mkdirSync(p, { recursive: true }); fs.chmodSync(p, mode); return p; };

// The server sets umask 077 (config.ts), which would make every new folder private by itself: these tests use the
// usual 022, so what they see is this feature's doing.
beforeEach(() => {
  umask = process.umask(0o022);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwprivate-')));
  proj = path.join(root, 'demo');
  fs.mkdirSync(proj);
});
afterEach(() => { process.umask(umask); fs.rmSync(root, { recursive: true, force: true }); });

describe('keepCodeworksPrivate', () => {
  it('takes every other account off .codeworks and the folders named inside it, keeping the owner’s own access', () => {
    const cw = open(path.join(proj, '.codeworks'), 0o2775);
    const notes = open(path.join(cw, 'notes'), 0o755);
    const other = open(path.join(cw, 'board-history'), 0o755);
    keepCodeworksPrivate(cw, ['notes']);
    expect(modeOf(cw)).toBe(0o700);
    expect(modeOf(notes)).toBe(0o700);
    expect(modeOf(other)).toBe(0o755); // only what was named: CodeWorks never walks the folder
    expect(modeOf(proj)).toBe(0o755 & ~process.umask()); // the project itself is never changed
  });

  it('goes down the named folders in order and stops at one that is missing', () => {
    const cw = open(path.join(proj, '.codeworks'));
    const hist = open(path.join(cw, 'board-history'));
    keepCodeworksPrivate(cw, ['board-history', 'missing', 'x']);
    expect([modeOf(cw), modeOf(hist)]).toEqual([0o700, 0o700]);
  });

  it('leaves a project in the leave-as-is list exactly as it is', () => {
    const cw = open(path.join(proj, '.codeworks'));
    const notes = open(path.join(cw, 'notes'));
    keepCodeworksPrivate(cw, ['notes'], [proj]);
    expect([modeOf(cw), modeOf(notes)]).toEqual([0o755, 0o755]);
    // A project inside a listed folder is left alone too, and so is one reached through a link to it.
    const sub = path.join(proj, 'app');
    const subCw = open(path.join(sub, '.codeworks'));
    keepCodeworksPrivate(subCw, [], [proj]);
    expect(modeOf(subCw)).toBe(0o755);
    fs.symlinkSync(sub, path.join(root, 'alias'));
    keepCodeworksPrivate(path.join(root, 'alias', '.codeworks'), [], [proj]);
    expect(modeOf(subCw)).toBe(0o755);
  });

  it('never follows a link, and touches only a folder named .codeworks', () => {
    const target = open(path.join(root, 'elsewhere'));
    fs.symlinkSync(target, path.join(proj, '.codeworks'));
    keepCodeworksPrivate(path.join(proj, '.codeworks'), []);
    expect(modeOf(target)).toBe(0o755);
    const docs = open(path.join(proj, 'docs'));
    keepCodeworksPrivate(docs, []);
    expect(modeOf(docs)).toBe(0o755);
    // A linked folder inside: the link's target is not changed (and the folders after it are not reached).
    const cw2 = open(path.join(root, 'p2', '.codeworks'));
    const deeper = open(path.join(target, 'sub'));
    fs.symlinkSync(target, path.join(cw2, 'notes'));
    keepCodeworksPrivate(cw2, ['notes', 'sub']);
    expect([modeOf(cw2), modeOf(target), modeOf(deeper)]).toEqual([0o700, 0o755, 0o755]);
  });

  it('never throws: a missing folder or a file named .codeworks is simply left', () => {
    expect(() => keepCodeworksPrivate(path.join(proj, '.codeworks'), ['notes'])).not.toThrow();
    fs.writeFileSync(path.join(proj, '.codeworks'), 'x');
    fs.chmodSync(path.join(proj, '.codeworks'), 0o644);
    expect(() => keepCodeworksPrivate(path.join(proj, '.codeworks'))).not.toThrow();
    expect(modeOf(path.join(proj, '.codeworks'))).toBe(0o644);
  });

  it.skipIf(IN_CLEAN_SOURCE)("leaves the assistant's project (and anything in it) as it is by default", () => {
    const own = profile().assistantDir;
    expect(LEAVE_AS_IS).toContain(own);
    expect(leftAsIs(own)).toBe(true);
    expect(leftAsIs(`${own}/android`)).toBe(true);
    expect(leftAsIs(`${own}x`)).toBe(false);
    expect(leftAsIs(proj)).toBe(false);
  });
});

describe('where CodeWorks writes into .codeworks', () => {
  it('uploads: .codeworks and uploads are made private, new or already there', () => {
    const dir = safeUploadDir(proj);
    expect([modeOf(path.join(proj, '.codeworks')), modeOf(dir)]).toEqual([0o700, 0o700]);
    const p2 = path.join(root, 'p2');
    open(path.join(p2, '.codeworks', 'uploads'));
    fs.chmodSync(path.join(p2, '.codeworks'), 0o755);
    safeUploadDir(p2);
    expect([modeOf(path.join(p2, '.codeworks')), modeOf(path.join(p2, '.codeworks', 'uploads'))]).toEqual([0o700, 0o700]);
  });

  it('a board’s version history: .codeworks, board-history and the board’s folder', () => {
    open(path.join(proj, '.codeworks'));
    record(proj, 'flow', '{"elements":[]}');
    const cw = path.join(proj, '.codeworks');
    expect([modeOf(cw), modeOf(path.join(cw, 'board-history')), modeOf(path.join(cw, 'board-history', 'flow'))]).toEqual([0o700, 0o700, 0o700]);
  });
});
