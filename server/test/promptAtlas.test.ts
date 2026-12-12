import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ATLAS, autoRowFor, dialogShaped, rowsFor, stopOf } from '../src/lib/promptAtlas.js';

// The compatibility gate for the prompt atlas: every row's saved screens match it and no other row, its look-alikes
// don't match it, and a row with an `auto` has both kinds. The screens are under test/fixtures/atlas/. Those named in a row
// were captured raw from a real Claude Code (the row's seenOn; scripts/capture-screens.ts records new ones), with only the
// folder names changed; the others are marked synthetic below. A new Claude Code release that changes a dialog fails here.

const DIR = path.join(import.meta.dirname, 'fixtures', 'atlas');
const shot = (f: string) => fs.readFileSync(path.join(DIR, f), 'utf8');
/** Screens used by this test that no row names: not real captures except idle-start (real) — the rest are synthetic look-alikes of what is not a stop. */
const OTHERS = ['idle-start.txt', 'working.txt', 'login-method.txt', 'unlisted-dialog.txt'];
/** Of those, the only one captured from a real Claude Code (2.1.316); the rest are made by hand. */
const OTHERS_SYNTHETIC = ['working.txt', 'login-method.txt', 'unlisted-dialog.txt'];

describe('the table', () => {
  it('has unique ids, a version each row was seen on, and every named fixture exists', () => {
    expect(new Set(ATLAS.map((r) => r.id)).size).toBe(ATLAS.length);
    for (const r of ATLAS) {
      expect(r.seenOn, r.id).toMatch(/^\d+\.\d+\.\d+$/);
      expect(r.fixture.length, `${r.id} needs a saved screen`).toBeGreaterThan(0);
      expect(r.lookAlikes.length, `${r.id} needs a look-alike`).toBeGreaterThan(0);
      for (const f of [...r.fixture, ...r.lookAlikes]) expect(fs.existsSync(path.join(DIR, f)), `${r.id}: ${f}`).toBe(true);
    }
  });

  it('no saved screen sits unused in the folder (every one is named by a row or by this test)', () => {
    const named = new Set([...ATLAS.flatMap((r) => [...r.fixture, ...r.lookAlikes]), ...OTHERS]);
    for (const f of fs.readdirSync(DIR)) expect(named.has(f), `${f} is named by no row`).toBe(true);
  });

  it('says which saved screens are made by hand; the others are raw captures from the version the row says', () => {
    for (const r of ATLAS) {
      const all = [...r.fixture, ...r.lookAlikes];
      for (const f of r.synthetic) expect(all, `${r.id}: ${f} is marked synthetic but is not one of its screens`).toContain(f);
      for (const f of r.fixture.filter((x) => !r.synthetic.includes(x))) {
        // a capture shows the version in its welcome header when the screen has one: it must be the one the row says
        const m = /Claude Code v(\d+\.\d+\.\d+)/.exec(shot(f));
        if (m) expect(m[1], `${r.id}: ${f} was captured from ${m[1]}`).toBe(r.seenOn);
      }
    }
    const synthetic = new Set([...ATLAS.flatMap((r) => r.synthetic), ...OTHERS_SYNTHETIC]);
    expect([...synthetic].every((f) => fs.existsSync(path.join(DIR, f)))).toBe(true);
    // the real captures: every row has at least one (a row proved only by hand-made screens proves nothing about Claude Code)
    // (api-retry is the known exception: its wording is Claude Code 2.1.311's, from the stuck tests, but no screen of it was saved.)
    for (const r of ATLAS.filter((x) => x.id !== 'api-retry')) expect(r.fixture.filter((f) => !r.synthetic.includes(f)).length, `${r.id} has no real capture`).toBeGreaterThan(0);
  });

  it('every row\'s saved screens match that row and no other', () => {
    for (const r of ATLAS) for (const f of r.fixture) expect(rowsFor(shot(f)).map((x) => x.id), `${r.id}: ${f}`).toEqual([r.id]);
  });

  it('every row\'s look-alikes do not match it', () => {
    for (const r of ATLAS) for (const f of r.lookAlikes) expect(rowsFor(shot(f)).map((x) => x.id), `${r.id}: ${f}`).not.toContain(r.id);
  });

  it('a row with an auto key: only the text style screen, with every condition, and look-alikes that match nothing at all', () => {
    const autos = ATLAS.filter((r) => r.auto);
    expect(autos.map((r) => r.id)).toEqual(['text-style']);
    const a = autos[0].auto!;
    expect(a).toMatchObject({ keys: ['Enter'], cleanEditionOnly: true, firstRunOnly: true, looks: 2, oncePerSession: true, notIfTyped: true, notWhileTyping: true });
    expect(a.note).toContain('Dark mode');
    expect(autos[0].lookAlikes.length).toBeGreaterThanOrEqual(3);
    for (const f of autos[0].lookAlikes) { expect(rowsFor(shot(f)), f).toEqual([]); expect(autoRowFor(shot(f)), f).toBeNull(); }
    expect(autoRowFor(shot('text-style.txt'))?.id).toBe('text-style');
    // no other screen of the atlas lets a key be pressed
    for (const f of fs.readdirSync(DIR).filter((x) => x !== 'text-style.txt')) expect(autoRowFor(shot(f)), f).toBeNull();
  });

  it('a key is pressed only where the screen is exactly one known thing: another row recognising it too makes it none', () => {
    const t = shot('text-style.txt');
    expect(autoRowFor(t)?.id).toBe('text-style');
    // the retry line drawn inside the preview block: both rows would recognise it
    const both = t.replace(/(╌{8,}\n)/, '$1  API Error · Retrying in 5 seconds… (attempt 2/10)\n');
    expect(rowsFor(both).map((r) => r.id).sort()).toEqual(['api-retry', 'text-style']);
    expect(autoRowFor(both)).toBeNull();
  });

  it('a screen of a pane whose Claude exited is no row', () => {
    for (const r of ATLAS) for (const f of r.fixture) expect(rowsFor(`${shot(f)}\nPane is dead (status 0)`).filter((x) => x.id !== 'api-retry'), `${r.id}`).toEqual([]);
  });

  it('no saved screen holds a home folder, a login or a key', () => {
    for (const f of fs.readdirSync(DIR)) {
      const t = shot(f);
      expect(t, f).not.toMatch(/\/home\/(?!dev\/)|sk-ant-|Bearer |@gmail|claude-\d{3,}/);
    }
  });
});

describe('stops CodeWorks has no card of its own for', () => {
  it('a question, the trust question and the retry line have their own ways: no stop', () => {
    for (const f of ['permission-prompt.txt', 'ask-question.txt', 'folder-trust.txt', 'api-retry.txt']) expect(stopOf(shot(f), true), f).toBeNull();
  });

  it('a listed stop with a notice card is named, with its row', () => {
    expect(stopOf(shot('bypass-warning.txt'), true)).toMatchObject({ row: { id: 'bypass-warning' }, text: 'Claude Code is waiting at: Bypass Permissions mode warning' });
    expect(stopOf(shot('mcp-elicitation.txt'), false)).toMatchObject({ row: { id: 'mcp-elicitation' } });
  });

  it('the text style screen is a stop only where nothing presses Enter on it (not the clean edition)', () => {
    expect(stopOf(shot('text-style.txt'), true)).toBeNull();
    expect(stopOf(shot('text-style.txt'), false)).toMatchObject({ row: { id: 'text-style' } });
  });

  it('a dialog nobody listed is a stop with no row; so is the login screen', () => {
    expect(stopOf(shot('unlisted-dialog.txt'), true)).toEqual({ row: null, text: "Claude Code stopped at a screen CodeWorks doesn't know" });
    expect(stopOf(shot('login-method.txt'), true)?.row).toBeNull();
    // a text style screen with another highlight is not the row, and it waits for someone: unlisted
    expect(stopOf(shot('text-style-light-highlighted.txt'), true)?.row).toBeNull();
  });

  it('nothing else is: the input box, a working screen, a reply that quotes a dialog, a pane that exited', () => {
    for (const f of ['idle-start.txt', 'working.txt', 'folder-trust-in-reply.txt', 'numbered-list-in-reply.txt', 'retrying-in-reply.txt', 'text-style-above-input-box.txt']) expect(stopOf(shot(f), true), f).toBeNull();
    expect(stopOf(`${shot('unlisted-dialog.txt')}\nPane is dead (status 1)`, true)).toBeNull();
    expect(stopOf('', true)).toBeNull();
  });

  it('a dialog is drawn instead of the input box: a hint or an option block above an input box is Claude\'s text', () => {
    const rule = '─'.repeat(80);
    const box = `\n${rule}\n❯ \n${rule}\n  ? for shortcuts\n`;
    expect(dialogShaped(shot('unlisted-dialog.txt'))).toBe(true);
    expect(dialogShaped(`${shot('unlisted-dialog.txt')}${box}`)).toBe(false);
    expect(dialogShaped(`● Press Esc to cancel\n${box}`)).toBe(false);
    expect(dialogShaped('Esc to cancel')).toBe(true);
    // a prompt of the user echoed, then Claude working: no hint, no option block
    expect(dialogShaped('❯ fix it\n  and then more text\n\n● Working on it')).toBe(false);
    // Claude's working line, whichever spinner frame it is on, comes after an echoed message
    for (const frame of ['●', '✻', '✽', '✢', '✳', '✶', '·']) expect(dialogShaped(`❯ fix it\n  and then more text\n\n${frame} Working on it`), frame).toBe(false);
    // two rows marked with ❯ in a row are not a block with a row under it
    expect(dialogShaped('❯ one\n❯ two\n')).toBe(false);
  });
});
