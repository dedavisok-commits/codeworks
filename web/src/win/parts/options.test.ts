import { describe, it, expect } from 'vitest';
import { parsePrompt } from './options';

const PROMPT = ` Bash command\n   rm -rf build\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and always allow access to /srv/www/test from this project\n   3. No\n Esc to cancel · Tab to amend\n`;

describe('parsePrompt', () => {
  it('reads Claude permission choices from the screen', () => {
    const p = parsePrompt(PROMPT);
    expect(p.question).toBe('Do you want to proceed?');
    expect(p.choices.map((c) => [c.key, c.label, c.selected])).toEqual([['1', 'Yes', true], ['2', 'Yes, and always allow access to /srv/www/test from this project', false], ['3', 'No', false]]);
    expect(p.canCancel).toBe(true);
  });
  it('ignores numbered lists above the real prompt box (they must never label the buttons)', () => {
    const screen = `Here is my plan:\n1. No, do not run this\n2. Delete everything\n3. Something else\n\n` + PROMPT;
    expect(parsePrompt(screen).choices.map((c) => c.label)).toEqual(['Yes', 'Yes, and always allow access to /srv/www/test from this project', 'No']);
  });
  it('returns nothing for a numbered list without the ❯ marker (not a prompt)', () => {
    expect(parsePrompt('Steps:\n1. Build\n2. Test\n❯ \n').choices).toEqual([]);
    expect(parsePrompt('❯ \n  ⏵⏵ accept edits on').choices).toEqual([]);
  });
});

describe('signature identifies the prompt, not just its choices', () => {
  const box = (file: string) => [
    '─────────────────────────────────────────', ' Edit file', ` ${file}`, ' Do you want to make this edit to ' + file + '?',
    ' ❯ 1. Yes', '   2. Yes, allow all edits during this session (shift+tab)', '   3. No', '', ' Esc to cancel',
  ].join('\n');
  it('two edit prompts with identical choices get different signatures', () => {
    const a = parsePrompt(box('README.md')), b = parsePrompt(box('.env'));
    expect(a.choices).toHaveLength(3);
    expect(a.signature).not.toBe(b.signature);
    expect(parsePrompt('reply text\nmore\n' + box('README.md')).signature).toBe(a.signature); // text above the box doesn't matter
  });
});
