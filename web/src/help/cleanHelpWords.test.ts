// @vitest-environment node
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { helpForEdition } from './edition';
import { HOME_PROFILE } from '../../../server/src/profile/home';

// The clean edition's Help must not talk about the home-only parts: the rented-server tools (Client servers, Push update,
// renting) and the home edition's always-on assistant. A passage about one belongs between home-only markers (edition.ts),
// or is worded so both editions can read it. The Android tools, OpenClaw and sessions on other boxes are in the clean
// edition too, behind their switches, so their Help is there: the words below for them are gone from this list.
// Not covered on purpose: the search keywords in front matter.

const dir = path.dirname(fileURLToPath(import.meta.url));
const topicsDir = path.join(dir, 'topics');
const files: Record<string, string> = {};
for (const f of fs.readdirSync(topicsDir)) if (f.endsWith('.md')) files[`./topics/${f}`] = fs.readFileSync(path.join(topicsDir, f), 'utf8');
const glossary = fs.readFileSync(path.join(dir, 'glossary.md'), 'utf8');

// The always-on assistant's name is read from the home profile (its sessions' name prefix), so this file names no one; in
// the clean source the prefix is empty and the word is left out.
const ASSISTANT = HOME_PROFILE.automaticSessionPrefix.replace(/[^a-z0-9]+$/i, '');
const WORDS = ['client servers?\\b', 'push update', 'renting', 'rented', ...(ASSISTANT ? [ASSISTANT] : [])];
const HOME_ONLY_WORDS = new RegExp(WORDS.join('|'), 'i');
const ALLOWED: RegExp[] = [];
// The door topic tells a clean server's owner that a server someone else rents out for them keeps its own door.
const ALLOWED_IN: Record<string, RegExp> = { './topics/door.md': /rented/i };

describe('the clean edition Help', () => {
  const clean = helpForEdition(files, glossary, 'clean');
  const texts: [string, string][] = [...Object.entries(clean.files), ['glossary', clean.glossary ?? '']];

  it('names no home-only part', () => {
    const found: string[] = [];
    for (const [name, text] of texts) {
      // Only the body counts: the front matter's search words are not shown.
      const body = text.replace(/^---\n[\s\S]*?\n---\n/, '');
      body.split('\n').forEach((line, i) => {
        if (ALLOWED.some((a) => a.test(line)) || ALLOWED_IN[name]?.test(line)) return;
        const m = HOME_ONLY_WORDS.exec(line);
        if (m) found.push(`${name}:${i + 1}: "${m[0]}"`);
      });
    }
    expect(found).toEqual([]);
  });

  it("never names the home box's Android build command, not even in the search words (it isn't in the clean package)", () => {
    const tool = 'cw-android-' + 'build';
    const found = texts.filter(([, text]) => text.includes(tool)).map(([name]) => name);
    expect(found).toEqual([]);
  });
});
