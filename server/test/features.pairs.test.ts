import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The design notes: a web feature's definition is on the server, in the matching folder
// (web/src/features/<id>/ needs server/src/features/<id>/index.ts; web/src/homeFeatures/<id>/ needs
// server/src/homeFeatures/<id>/index.ts). Without one the web side would never be on.
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const foldersIn = (dir: string): string[] => {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); } catch { return []; }
};

/** Web feature folders (as `<dir>/<id>`) with no server definition in the matching folder. */
function withoutDefinition(webSrc: string, serverSrc: string): string[] {
  const out: string[] = [];
  for (const dir of ['features', 'homeFeatures']) {
    for (const id of foldersIn(path.join(webSrc, dir))) {
      if (!fs.existsSync(path.join(serverSrc, dir, id, 'index.ts'))) out.push(`${dir}/${id}`);
    }
  }
  return out;
}

describe('every web feature has its server definition', () => {
  it('in the real tree', () => {
    expect(withoutDefinition(path.join(REPO, 'web/src'), path.join(REPO, 'server/src'))).toEqual([]);
  });

  it('finds a folder without one (the two fixture trees name different features)', () => {
    const web = path.join(REPO, 'web/src/test/featureSample');
    const server = path.join(REPO, 'server/test/fixtures/featureTree');
    expect(withoutDefinition(web, server)).toEqual(['features/sample-web', 'homeFeatures/home-web']);
  });
});
