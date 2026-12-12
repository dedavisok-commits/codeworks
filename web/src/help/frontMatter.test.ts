// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { frontForEdition, helpForEdition } from './edition';
import { buildContent, parseTopic } from './format';

// A topic's front matter by edition: the clean build drops the covered file names and the stamp, and the search words that
// only mean something at home (`home-keywords:`) join the keywords at home only.
const TOPIC = [
  '---', 'id: tools', 'title: Tools', 'kind: window', 'covers:', '  - web/src/win/parts/ToolsView.tsx', '  - server/src/routes/controlOpenclaw.ts',
  'keywords: tools, connectors', 'home-keywords: openclaw, kiosk', 'edition-note: no', 'stamp: 0123456789ab', '---', '# Tools', 'Body.', '',
].join('\n').replace('edition-note: no\n', '');

describe('front matter by edition', () => {
  it('home: the covers stay, the home keywords join the keywords, the home-keywords line goes', () => {
    const t = parseTopic(frontForEdition(TOPIC, 'home'), 'tools');
    expect(t.problems).toEqual([]);
    expect(t.covers).toEqual(['web/src/win/parts/ToolsView.tsx', 'server/src/routes/controlOpenclaw.ts']);
    expect(t.keywords).toEqual(['tools', 'connectors', 'openclaw', 'kiosk']);
    expect(t.stamp).toBe('0123456789ab');
  });

  it('clean: no covered file names, no stamp, and none of the home keywords', () => {
    const text = frontForEdition(TOPIC, 'clean');
    expect(text).not.toMatch(/openclaw|kiosk|ToolsView|0123456789ab/i);
    const t = parseTopic(text, 'tools');
    expect(t.keywords).toEqual(['tools', 'connectors']);
    expect(t.body).toContain('Body.');
  });

  it('the source file (with home-keywords) is a valid topic for the help check', () => {
    expect(parseTopic(TOPIC, 'tools').problems).toEqual([]);
  });

  it('the clean index has no entry made from a home keyword; the home index has', () => {
    const clean = helpForEdition({ './topics/tools.md': TOPIC }, null, 'clean');
    expect(JSON.stringify(buildContent(clean.files, null).index)).not.toMatch(/openclaw/i);
    const home = helpForEdition({ './topics/tools.md': TOPIC }, null, 'home');
    expect(JSON.stringify(buildContent(home.files, null).index)).toMatch(/openclaw/i);
  });
});
