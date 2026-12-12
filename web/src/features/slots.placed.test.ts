import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { PROFILE } from '../profile';

// Every slot (web/src/features/types.ts) is placed on its screen: some shipped file draws it with <Slot name="...">
// or reads it with useSlotEntries('...'). (settings.card is drawn by Settings › Features, lane 1A.)
// cd web && NODE_ENV=test npx vitest run src/features/slots.placed.test.ts
const src = path.join(import.meta.dirname, '..');
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(p)) : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
});

describe('slots', () => {
  const types = fs.readFileSync(path.join(src, 'features/types.ts'), 'utf8');
  const body = types.slice(types.indexOf('export interface SlotProps'), types.indexOf('export type SlotName'));
  const names = [...body.matchAll(/^\s+'([A-Za-z]+\.[A-Za-z]+)':/gm)].map((m) => m[1]);
  const used = new Set<string>();
  for (const f of walk(src)) {
    const text = fs.readFileSync(f, 'utf8');
    for (const m of text.matchAll(/<Slot name="([A-Za-z]+\.[A-Za-z]+)"|useSlotEntries\('([A-Za-z]+\.[A-Za-z]+)'\)|data-slot="([A-Za-z]+\.[A-Za-z]+)"/g)) used.add(m[1] ?? m[2] ?? m[3]);
  }

  // The contract is one of the build papers the clean source leaves out, so there this one is skipped.
  const contractFile = path.join(src, '..', '..', 'docs', 'FEATURE-CONTRACT.md');
  it.skipIf(PROFILE.edition === 'clean' && !fs.existsSync(contractFile))('the contract (section 4) and the types name the same slots', () => {
    const contract = fs.readFileSync(contractFile, 'utf8');
    const table = contract.slice(contract.indexOf('| Slot | Props | Where |'), contract.indexOf('`project` is the project folder'));
    const inContract = [...table.matchAll(/^\| `([A-Za-z]+\.[A-Za-z]+)` \|/gm)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(0);
    expect([...inContract].sort()).toEqual([...names].sort());
  });

  it.each(names.filter((n) => n !== 'settings.card'))('%s is placed', (name) => { expect(used.has(name), name).toBe(true); });

  it('no screen draws a slot the contract does not name', () => {
    for (const u of used) expect(names, u).toContain(u);
  });
});
