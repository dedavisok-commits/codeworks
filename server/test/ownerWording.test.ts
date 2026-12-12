import fs from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { DATA_DIR } from '../src/config.js';
import { setEditionForTests } from '../src/profile/index.js';
import { boxName, owner, ownerPossessive, syncOwnerFile } from '../src/lib/owner.js';
import { addResult, ownerActor } from '../src/lib/waitingOnYouText.js';
import { noList } from '../src/services/askClaude.js';
import { coordinatorNote } from '../src/services/coordinator.js';
import { offLimitsMessage } from '../src/services/remote/offLimits.js';
import { template } from '../src/lib/ideasFile.js';
import { waitsOnOwner } from '../src/lib/checklist.js';
import { profile } from '../src/profile/index.js';
import { HOME_PROFILE } from '../src/profile/home.js';
import { IN_CLEAN_SOURCE } from './edition.js';

// The wording that reaches a person or a Claude session names the owner: the owner at home, the name typed at setup on a clean
// server (DATA_DIR/owner.json, which the bridge mod reads too). Nothing of the owner's may show there.
const FILE = `${DATA_DIR}/owner.json`;
let restore: (() => void) | null = null;
afterEach(() => { restore?.(); restore = null; fs.rmSync(FILE, { force: true }); });

const clean = (name: string | null) => {
  restore = setEditionForTests('clean');
  if (name) fs.writeFileSync(FILE, JSON.stringify({ name }));
};

describe('owner wording', () => {
  it.skipIf(IN_CLEAN_SOURCE)('home: the texts read as they always did', () => {
    expect(owner()).toBe('the owner');
    expect(ownerPossessive()).toBe("the owner's");
    expect(boxName()).toBe('This server');
    expect(noList()).toBe(`This session has no Ask AI list (CodeWorks didn't start it), so nothing was recorded. Give ${owner()} the answer in your reply.`);
    expect(addResult('w3')).toBe(`Added w3 to ${ownerPossessive()} Waiting On You window. Still tell them about it in your reply.`);
    expect(ownerActor()).toBe('owner');
    expect(waitsOnOwner('the owner')).toBe(true);
    expect(waitsOnOwner('Claude, then the owner')).toBe(false);
  });

  it('clean: messages say Sam and never the home owner', () => {
    clean('Sam');
    expect(owner()).toBe('Sam');
    expect(noList()).toBe("This session has no Ask AI list (CodeWorks didn't start it), so nothing was recorded. Give Sam the answer in your reply.");
    expect(addResult('w3')).toBe("Added w3 to Sam's Waiting On You window. Still tell them about it in your reply.");
    const all = [noList(), addResult('w1'), coordinatorNote(), offLimitsMessage(), template(), String(boxName()), profile().interviewBashLines.join('\n')].join('\n');
    expect(all).toContain('Sam');
    // (the home profile's own details; the clean source has none, and the clean check reads it for them)
    if (!IN_CLEAN_SOURCE) expect(all).not.toMatch(new RegExp([HOME_PROFILE.ownerName ?? '', HOME_PROFILE.boxName, `${HOME_PROFILE.dataRoot}/`].join('|'), 'i'));
    expect(ownerActor()).toBe('owner');
    expect(waitsOnOwner('Sam')).toBe(true);
    expect(waitsOnOwner('the owner')).toBe(false);
  });

  it('clean with no name yet: "the owner"', () => {
    clean(null);
    expect(owner()).toBe('the owner');
    expect(ownerPossessive()).toBe("the owner's");
    expect(noList()).toContain('Give the owner the answer');
  });

  it.skipIf(IN_CLEAN_SOURCE)('at home syncOwnerFile writes the name the bridge mod reads, and the folders above the projects', () => {
    fs.rmSync(FILE, { force: true });
    syncOwnerFile();
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8')) as { name: string; stopDirs: string[] };
    expect(j.name).toBe('the owner');
    expect(j.stopDirs).toEqual(expect.arrayContaining(['/data', '/srv/www']));
    const before = fs.statSync(FILE).mtimeMs;
    syncOwnerFile();
    expect(fs.statSync(FILE).mtimeMs).toBe(before);
  });
});
