import { describe, it, expect } from 'vitest';
import { GUIDE_DESCRIPTION_MAX, GUIDE_PLUGIN, buildGuide, guideLine, guideProblems, guideText, skillMd } from './guideSkill';
import { helpForEdition } from './edition';
import { expectFast } from '../../../server/test/helpers/timing';

// The CodeWorks Guide skill's generator: made-up topics with pictures, links and home-only passages become the right
// files. Every name here is made up.
// A made-up box name, as a home-only passage might write one.
const BOX = 'TESTBOX9';
const topic = (id: string, title: string, body: string, extra = '') =>
  `---\nid: ${id}\ntitle: ${title}\nkind: window\ncovers:\n  - web/src/x.ts\nkeywords: ${id}, alpha, beta\nstamp: 0123456789ab\n${extra}---\n# ${title}\n\n${body}\n`;

const TOPICS: Record<string, string> = {
  'web/src/help/topics/alpha.md': topic('alpha', 'Alpha window', [
    'Open it from the **Add window** menu. See [the beta window](help:beta) and [the beta heading](help:beta#how-to-open-it), the [commit](help:glossary#commit) word,',
    '[the index](help:index), [start the tour](action:tour), and [the notes](https://example.org/notes).',
    '',
    '![2: the Alpha window with its list (example data)](shot:alpha-step.png)',
    '![](shot:empty-alt.png)',
    '<!-- home-only -->',
    `On ${BOX} the test phone shows here. See [the phone](help:phone-only).`,
    '<!-- /home-only -->',
    '<!-- clean-only -->',
    'On this server the list is short.',
    '<!-- /clean-only -->',
    '```',
    '![kept in code](shot:code.png)',
    '```',
  ].join('\n')),
  'web/src/help/topics/beta.md': topic('beta', 'Beta window', '## How to open it\n\nClick it. Back to [alpha](help:alpha).'),
  'web/src/help/topics/phone-only.md': topic('phone-only', 'Phone', 'Only at home.', 'edition: home\n'),
};
const GLOSSARY = '# Glossary\n\nThe words.\n\n## Commit\n\nA saved point. See [Alpha](help:alpha).\n\n<!-- home-only -->\n## Test phone\n\nHome only.\n<!-- /home-only -->\n';

describe('guideLine and guideText', () => {
  it('turns a picture into a plain sentence from its alt text, without its number, and drops one with no alt text', () => {
    expect(guideLine('![2: the list, side by side (example data)](shot:a.png)')).toBe('(Picture, not shown here: the list, side by side (example data))');
    expect(guideLine('before ![](shot:a.png) after')).toBe('before  after');
  });
  it('strips every number mark from a caption, not only the first', () => {
    expect(guideLine('![1: the groups; 3: Search help; 6: Glossary; 7: Index](shot:a.png)')).toBe('(Picture, not shown here: the groups; Search help; Glossary; Index)');
    expect(guideLine('![The tab, with how many files differ; 2: the letter; 4: the Refresh button](shot:a.png)')).toBe('(Picture, not shown here: The tab, with how many files differ; the letter; the Refresh button)');
    expect(guideLine('![Step 3 of 7: the meter](shot:a.png)')).toBe('(Picture, not shown here: Step 3 of 7: the meter)');
  });
  it('names the reference file for a topic link, leaves a glossary word as the word, and keeps an outside address', () => {
    expect(guideLine('See [the beta window](help:beta#how-to-open-it) now')).toBe('See the beta window (see `reference/beta.md`) now');
    expect(guideLine('The [commit](help:glossary#commit) word')).toBe('The commit word');
    expect(guideLine('[the index](help:index) and [the tour](action:tour)')).toBe('the index (see `reference/index.md`) and the tour');
    expect(guideLine('[notes](https://example.org/n)')).toBe('notes (https://example.org/n)');
    expect(guideLine('[odd](bogus:thing)')).toBe('odd');
  });
  it('leaves fenced code as it is', () => {
    expect(guideText('a ![x](shot:a.png)\n```\n![x](shot:a.png) [y](help:z)\n```\nb [y](help:z)')).toBe('a (Picture, not shown here: x)\n```\n![x](shot:a.png) [y](help:z)\n```\nb y (see `reference/z.md`)');
  });
  it('timing: a 1 MB text of unclosed brackets and pictures, with and without line breaks, finishes at once', () => {
    const cases = ['[a'.repeat(500_000), '![a](shot:'.repeat(100_000), `${'[a](help:b) '.repeat(80_000)}`, ('![x' + '(y'.repeat(100) + '\n').repeat(4000), '['.repeat(1_000_000),
      '![\n'.repeat(333_000), '![](\n'.repeat(160_000), '![a'.repeat(330_000), ('![' + 'a'.repeat(1990) + '\n').repeat(500), '```\n![\n'.repeat(120_000)];
    for (const c of cases) expectFast(`guideText on ${c.slice(0, 12)}`, () => guideText(c), 1500);
  });
});

describe('buildGuide', () => {
  const g = buildGuide(TOPICS, GLOSSARY);
  it('makes the plugin, the skill, an index, the glossary and one file per clean topic, and nothing for a home-only topic', () => {
    expect(Object.keys(g.files)).toEqual([
      '.claude-plugin/plugin.json',
      'skills/ask/SKILL.md',
      'skills/ask/reference/alpha.md',
      'skills/ask/reference/beta.md',
      'skills/ask/reference/glossary.md',
      'skills/ask/reference/index.md',
    ]);
    expect(g.topics).toEqual(['alpha', 'beta']);
    expect(g.problems).toEqual([]);
    expect(JSON.parse(g.files['.claude-plugin/plugin.json']).name).toBe(GUIDE_PLUGIN);
  });
  it('writes a topic as the clean edition has it: no home-only passage, the clean-only one kept, pictures and links plain, code untouched', () => {
    const a = g.files['skills/ask/reference/alpha.md'];
    expect(a).not.toContain(BOX);
    expect(a).not.toContain('test phone');
    expect(a).not.toContain('phone-only');
    expect(a).toContain('On this server the list is short.');
    expect(a).toContain('(Picture, not shown here: the Alpha window with its list (example data))');
    expect(a).toContain('See the beta window (see `reference/beta.md`) and the beta heading (see `reference/beta.md`)');
    expect(a).toContain('the commit word');
    expect(a).toContain('![kept in code](shot:code.png)');
    expect(a).not.toMatch(/^---$/m);
    expect(a.startsWith('# Alpha window')).toBe(true);
  });
  it('keeps whole keywords, earliest first, up to 300 characters, in the index', () => {
    const many = Array.from({ length: 60 }, (_, i) => `keyword-number-${i}`).join(', ');
    const g2 = buildGuide({ 'web/src/help/topics/long.md': topic('long', 'Long', 'Text.').replace('keywords: long, alpha, beta', `keywords: ${many}`) }, null);
    const line = g2.files['skills/ask/reference/index.md'].split('\n').find((l) => l.includes('reference/long.md'))!;
    const words = line.slice(line.indexOf('Words: ') + 7);
    expect(words.length).toBeLessThanOrEqual(300);
    expect(words.startsWith('keyword-number-0, keyword-number-1,')).toBe(true);
    expect(words.endsWith(`keyword-number-${words.split(', ').length - 1}`)).toBe(true);
  });
  it('lists every topic in the index with its words, and keeps only the clean glossary terms', () => {
    const idx = g.files['skills/ask/reference/index.md'];
    expect(idx).toContain('- `reference/alpha.md`: Alpha window. Words: alpha, alpha, beta');
    expect(idx).not.toContain('phone-only');
    const gl = g.files['skills/ask/reference/glossary.md'];
    expect(gl).toContain('## Commit');
    expect(gl).toContain('Alpha (see `reference/alpha.md`)');
    expect(gl).not.toContain('Test phone');
  });
  it('gives the same files from the clean edition\'s Help as from the source (the clean pass is idempotent)', () => {
    const clean = helpForEdition(TOPICS, GLOSSARY, 'clean');
    expect(buildGuide(clean.files, clean.glossary).files).toEqual(g.files);
  });
  it('the skill text is typed-only with a short description', () => {
    const md = skillMd();
    expect(md).toMatch(/^disable-model-invocation: true$/m);
    expect(/^description: (.*)$/m.exec(md)![1].length).toBeLessThanOrEqual(GUIDE_DESCRIPTION_MAX);
    expect(md).toContain('$ARGUMENTS');
  });
});

describe('guideProblems', () => {
  const ok = buildGuide(TOPICS, GLOSSARY);
  it('reports a missing topic file, a left picture or Help link, and a long or missing description', () => {
    const { ['skills/ask/reference/beta.md']: _gone, ...fewer } = ok.files;
    expect(guideProblems(fewer, ['alpha', 'beta'])).toEqual(['no reference file for the topic "beta"']);
    expect(guideProblems({ ...ok.files, 'skills/ask/reference/alpha.md': 'x ![a](shot:a.png)\n[b](help:beta)' }, ['alpha', 'beta'])).toEqual(['alpha.md: 2 picture or Help link(s) left']);
    expect(guideProblems({ ...ok.files, 'skills/ask/SKILL.md': `---\ndescription: ${'x'.repeat(GUIDE_DESCRIPTION_MAX + 1)}\n---\n` }, ['alpha'])).toEqual(['the description is over 300 characters']);
    expect(guideProblems({ ...ok.files, 'skills/ask/SKILL.md': '---\nname: ask\n---\n' }, ['alpha'])).toEqual(['the skill has no description']);
    expect(guideProblems({}, [])).toEqual(expect.arrayContaining(['.claude-plugin/plugin.json is missing', 'skills/ask/reference/index.md is missing']));
  });
  it('timing: a 1 MB file of Help links in one line is checked at once', () => {
    const files = { ...ok.files, 'skills/ask/reference/alpha.md': '](help:'.repeat(150_000) };
    expectFast('guideProblems on 1 MB of links', () => guideProblems(files, ['alpha', 'beta']), 1500);
  });
});
