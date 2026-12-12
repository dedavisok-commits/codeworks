import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Two slips the clean-optional-features review found in the interface code, which ships in both editions:
// - a TLS certificate fingerprint written into the code (the Tools window once carried a phone's pinned certificate bytes
//   into the clean bundle). Whether a gateway's certificate matches a pin is the server's answer (pinMatches), from the
//   edition's profile; the interface never holds pin bytes of its own.
// - a JSX attribute written as a plain string with a {NAME} inside it (content="… on {BOX} …"), which shows the braces and
//   the name as they are instead of the value.

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function codeFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') codeFiles(p, out); continue; }
    if (!/\.(ts|tsx)$/.test(e.name) || /\.test\.tsx?$/.test(e.name) || e.name.endsWith('.d.ts')) continue;
    // The home profile holds the owner's own values on purpose; the clean build swaps it out.
    if (p.endsWith(path.join('profile', 'home.ts'))) continue;
    out.push(p);
  }
  return out;
}

const FILES = codeFiles(SRC);

describe('literals in the shipped interface code', () => {
  it('finds the files', () => {
    expect(FILES.length).toBeGreaterThan(100);
    expect(FILES.some((f) => f.endsWith(path.join('parts', 'ToolsView.tsx')))).toBe(true);
  });

  it('holds no certificate fingerprint bytes (three or more hex pairs joined by colons in a string)', () => {
    const fp = /['"`][0-9A-F]{2}(?::[0-9A-F]{2}){2,}/;
    const comment = /^\s*(\*|\/\/|\/\*)/; // comments don't ship
    const hits = FILES.flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').flatMap((l, i) => (fp.test(l) && !comment.test(l) ? [`${path.relative(SRC, f)}:${i + 1}`] : [])));
    expect(hits).toEqual([]);
  });

  it('has no {NAME} inside a plain-string JSX attribute (it would show as written)', () => {
    const lit = /\s[A-Za-z-]+="[^"\n]*(?<![{$])\{[A-Z][A-Z0-9_]*\}(?!\})[^"\n]*"/;
    const hits = FILES.filter((f) => f.endsWith('.tsx'))
      .flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').flatMap((l, i) => (lit.test(l) ? [`${path.relative(SRC, f)}:${i + 1}`] : [])));
    expect(hits).toEqual([]);
  });
});
