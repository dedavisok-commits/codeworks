// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import helpShots from './shotsPlugin';

// The build ships only the screenshots Help uses, from docs/screenshots/ as the last e2e run left them.

let dir = '';
afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

function load(files: Record<string, string>): { code: string; dirs: { help: string; shots: string } } {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-helpshots-'));
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
  const dirs = { help: path.join(dir, 'help'), shots: path.join(dir, 'shots') };
  const p = helpShots(dirs) as unknown as { resolveId(id: string): string | null; load(id: string): string | null };
  const id = p.resolveId('virtual:help-shots');
  expect(id).toBe('\0virtual:help-shots');
  expect(p.resolveId('./other')).toBeNull();
  return { code: p.load(id!)!, dirs };
}

describe('virtual:help-shots', () => {
  it('imports each screenshot the topics or the glossary use, once, and only ones that exist', () => {
    const { code, dirs } = load({
      'help/topics/a.md': '---\nid: a\nscreenshots: listed.png, gone.png\n---\n# A\n![x](shot:inline.png) ![y](shot:listed.png)',
      'help/topics/b.md': '---\nid: b\n---\n# B\n`![not](shot:code.png)` [link](help:a)',
      'help/glossary.md': '## Tab\n![t](shot:term.png)',
      'shots/listed.png': 'png', 'shots/inline.png': 'png', 'shots/term.png': 'png', 'shots/code.png': 'png', 'shots/unused.png': 'png',
    });
    const at = (n: string) => JSON.stringify(`${path.join(dirs.shots, n)}?url`);
    expect(code).toBe([
      `import s0 from ${at('inline.png')};`, `import s1 from ${at('listed.png')};`, `import s2 from ${at('term.png')};`,
      'export default { "inline.png": s0, "listed.png": s1, "term.png": s2 };', '',
    ].join('\n'));
  });

  it('no topics yet (or no glossary): an empty map', () => {
    expect(load({ 'shots/a.png': 'png' }).code).toBe('\nexport default {  };\n');
  });
});
