import { describe, it, expect } from 'vitest';
import { parsePrompt } from './options';
import * as server from '../../../../server/src/lib/prompt';

// Claude Code 2.1.296's folder-trust question, laid out as the TrustDialog and its permission-dialog frame draw it (read
// from the binary: a rule on top, one column of padding, a blank row between parts): the options have no numbers and ❯
// starts on "No, exit".
const RULE = '─'.repeat(120);
const trustScreen = (rows: string[], extra: string[] = []) => [
  '', RULE, ' Accessing workspace:', '', ' /home/owner/cwfs-abc123', '',
  ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source',
  " project, or work from your team). If not, take a moment to review what's in this folder first.", '',
  " Claude Code'll be able to read, edit, and execute files here.", '', ...extra, ' Security guide', '',
  ...rows, '', ' Enter to confirm · Esc to cancel', '', '', '',
].join('\n');
const TRUST = trustScreen([' ❯ No, exit', '   Yes, I trust this folder']);
// The same question after Down was pressed in the Terminal window.
const TRUST_ON_YES = trustScreen(['   No, exit', ' ❯ Yes, I trust this folder']);
// A folder whose own settings pre-approve things: the "No" keeps Claude running without them.
const TRUST_GRANTS = trustScreen([' ❯ No, continue without these permissions', '   Yes, I trust this folder'], [
  ' ⚠ This folder pre-approves 2 tool permissions in .claude/settings.json:', '   Bash(npm test), Bash(git status)',
  ' These will apply without asking. Only proceed if you trust this configuration.', '',
]);
// As the task describes it: no padding, the hint right under the rows, the question cut short.
const TRUST_FLAT = 'Accessing workspace: /home/owner/x\nQuick safety check: Is this a project you created or one you trust? …\n❯ No, exit\n  Yes, I trust this folder\nEnter to confirm · Esc to cancel\n';
// A line ending in "?" within the 6 rows above the list (as for numbered prompts) becomes the question.
const TRUST_QUESTION = [
  RULE.slice(0, 70), ' Accessing workspace:', '', ' /home/owner/x', '', ' Quick safety check: Is this a project you created or one you trust?', '',
  ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel',
].join('\n');

// The same question after the Terminal window took the session to about 137 columns: Claude Code wraps it again...
const TRUST_137 = TRUST.replace(
  ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source\n' +
  " project, or work from your team). If not, take a moment to review what's in this folder first.",
  ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from\n' +
  " your team). If not, take a moment to review what's in this folder first.");
// ...or tmux re-flows the lines it had at the narrower width, cutting words (here at 60 columns).
const TRUST_REFLOWED = TRUST.split('\n').flatMap((l) => (l.length > 60 && !l.startsWith('─') ? [l.slice(0, 60), l.slice(60)] : [l])).join('\n');

// Lookalikes that must never label the buttons.
const NO_HINT = trustScreen([' ❯ No, exit', '   Yes, I trust this folder']).replace(' Enter to confirm · Esc to cancel', ' Esc to cancel');
const HINT_TOO_FAR = TRUST.replace('   Yes, I trust this folder\n', '   Yes, I trust this folder\n\n\n\n');
const TWO_MARKED = trustScreen([' ❯ No, exit', ' ❯ Yes, I trust this folder']);
const NONE_MARKED = trustScreen(['   No, exit', '   Yes, I trust this folder']);
const THREE_ROWS = trustScreen([' ❯ No, exit', '   Yes, I trust this folder', '   Yes, and remember it']);
const OTHER_LABEL = trustScreen([' ❯ No, exit', '   Yes, I trust this folder!']);
const OTHER_NO = trustScreen([' ❯ No thanks', '   Yes, I trust this folder']);
const NOT_INDENTED = trustScreen([' ❯ No, exit', 'Yes, I trust this folder']);
const GREATER_MARK = trustScreen([' > No, exit', '   Yes, I trust this folder']);
// Claude's reply quoting the question, with its input box and two status lines below: those two are the last list.
const QUOTED = [
  '⏺ The trust question looks like this:', '', '   ❯ No, exit', '     Yes, I trust this folder', '', '   Enter to confirm · Esc to cancel', '',
  RULE, '❯ ', RULE, '  ⏵⏵ accept edits on (shift+tab to cycle)', '  Context left until auto-compact: 12%',
].join('\n');
// The question quoting a folder's settings shaped like a numbered prompt: the real rows below still win.
const NUMBERED_ABOVE = trustScreen([' ❯ No, exit', '   Yes, I trust this folder'], [
  ' ⚠ This folder pre-approves 2 tool permissions in .claude/settings.json:', " ❯ 1. No, don't trust it", '   2. Cancel', '',
]);
// A copy of the question with anything under its hint (Claude's input box) is no question.
const HINT_NOT_LAST = TRUST + '\n' + [RULE, '❯ ', RULE, '  ⏵⏵ accept edits on (shift+tab to cycle)'].join('\n');
// A real numbered prompt below the trust list wins over it.
const NUMBERED_BELOW = TRUST + '\n' + [RULE, ' Bash command', '   ls', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel'].join('\n');
// The numbered screens of options.test.ts: the change must not move them.
const PERMISSION = ` Bash command\n   rm -rf build\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and always allow access to /srv/www/test from this project\n   3. No\n Esc to cancel · Tab to amend\n`;
const EDIT = [RULE, ' Edit file', ' README.md', ' Do you want to make this edit to README.md?', ' ❯ 1. Yes', '   2. Yes, allow all edits during this session (shift+tab)', '   3. No', '', ' Esc to cancel'].join('\n');

const CONTEXT = [
  'Accessing workspace:', '/home/owner/cwfs-abc123',
  'Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source',
  "project, or work from your team). If not, take a moment to review what's in this folder first.",
  "Claude Code'll be able to read, edit, and execute files here.", 'Security guide',
];

describe('parsePrompt: the folder-trust question', () => {
  it('reads both rows in screen order, with the keys that reach each from the ❯ row', () => {
    const p = parsePrompt(TRUST);
    expect(p.choices).toEqual([
      { key: 'trust-no', label: 'No, exit', selected: true, keys: ['Enter'] },
      { key: 'trust-yes', label: 'Yes, I trust this folder', selected: false, keys: ['Down', 'Enter'] },
    ]);
    expect(p.question).toBe('Do you trust this folder?');
    expect(p.context).toEqual(CONTEXT);
    expect(p.canCancel).toBe(true);
    expect(p.signature).toBe([CONTEXT.join('').replace(/\s+/g, ''), 'trust-no.No, exit', 'trust-yes.Yes, I trust this folder'].join('|'));
  });

  it('follows ❯: after Down, "No" is Up then Enter and the signature stays the same', () => {
    const p = parsePrompt(TRUST_ON_YES);
    expect(p.choices.map((c) => [c.key, c.selected, c.keys])).toEqual([['trust-no', false, ['Up', 'Enter']], ['trust-yes', true, ['Enter']]]);
    expect(p.signature).toBe(parsePrompt(TRUST).signature);
  });

  it('the same question re-wrapped at another width keeps its signature; other words, another folder or other answers change it', () => {
    const sig = parsePrompt(TRUST).signature;
    // Claude Code drawing it again at another width (word wrap), and tmux re-flowing the old lines (cut mid-word).
    for (const s of [TRUST_137, TRUST_REFLOWED]) {
      expect(parsePrompt(s).context).not.toEqual(CONTEXT);
      expect(parsePrompt(s).signature).toBe(sig);
      expect(server.parsePrompt(s).signature).toBe(sig);
    }
    expect(parsePrompt(TRUST.replace('/home/owner/cwfs-abc123', '/home/owner/cwfs-abc124')).signature).not.toBe(sig);
    expect(parsePrompt(TRUST.replace('review what', 'read what')).signature).not.toBe(sig);
    expect(parsePrompt(TRUST_GRANTS).signature).not.toBe(sig);
    expect(parsePrompt(PERMISSION).signature).not.toBe(parsePrompt(PERMISSION.replace('rm -rf build', 'rm -rf built')).signature);
  });

  it('reads the "No, continue without these permissions" form', () => {
    const p = parsePrompt(TRUST_GRANTS);
    expect(p.choices.map((c) => [c.key, c.label, c.keys])).toEqual([['trust-no', 'No, continue without these permissions', ['Enter']], ['trust-yes', 'Yes, I trust this folder', ['Down', 'Enter']]]);
    expect(p.context).toContain('These will apply without asking. Only proceed if you trust this configuration.');
    expect(p.signature).not.toBe(parsePrompt(TRUST).signature);
  });

  it('reads it without padding, and takes the question from the line ending in "?" above', () => {
    const flat = parsePrompt(TRUST_FLAT);
    expect(flat.choices.map((c) => [c.label, c.keys])).toEqual([['No, exit', ['Enter']], ['Yes, I trust this folder', ['Down', 'Enter']]]);
    expect(flat.question).toBe('Do you trust this folder?');
    expect(flat.signature).toBe('Accessingworkspace:/home/owner/xQuicksafetycheck:Isthisaprojectyoucreatedoroneyoutrust?…|trust-no.No, exit|trust-yes.Yes, I trust this folder');
    expect(parsePrompt(TRUST_QUESTION).question).toBe('Quick safety check: Is this a project you created or one you trust?');
  });

  it('never reads a lookalike: no hint, hint too far, two ❯, no ❯, a third row, other labels, an unindented row, ">"', () => {
    for (const s of [NO_HINT, HINT_TOO_FAR, TWO_MARKED, NONE_MARKED, THREE_ROWS, OTHER_LABEL, OTHER_NO, NOT_INDENTED, GREATER_MARK]) {
      expect(parsePrompt(s), s).toEqual({ question: '', context: [], choices: [], canCancel: false, signature: '' });
    }
  });

  it('only the LAST list of 2+ rows counts: a quoted trust question above other rows is ignored', () => {
    expect(parsePrompt(QUOTED).choices).toEqual([]);
  });

  it('the lower dialog is the real one: a numbered lookalike above the question never takes its buttons', () => {
    const p = parsePrompt(NUMBERED_ABOVE);
    expect(p.choices.map((c) => [c.key, c.label, c.keys])).toEqual([['trust-no', 'No, exit', ['Enter']], ['trust-yes', 'Yes, I trust this folder', ['Down', 'Enter']]]);
    expect(parsePrompt(HINT_NOT_LAST).choices).toEqual([]);
  });

  it('a numbered prompt below wins, and numbered prompts read as before (no keys on their choices)', () => {
    const p = parsePrompt(NUMBERED_BELOW);
    expect(p.choices).toEqual([{ key: '1', label: 'Yes', selected: true }, { key: '2', label: 'No', selected: false }]);
    expect(parsePrompt(PERMISSION).choices.every((c) => !('keys' in c))).toBe(true);
    expect(parsePrompt(EDIT).signature).toBe('Edit file|README.md|Do you want to make this edit to README.md?|1.Yes|2.Yes, allow all edits during this session (shift+tab)|3.No');
  });

  it('a permission prompt keeps its exact lines: two commands that differ only in spacing never share a signature', () => {
    const prompt = (cmd: string) => PERMISSION.replace('   rm -rf build\n', `   ${cmd}\n`);
    const a = parsePrompt(prompt('rm -rf build /'));
    const b = parsePrompt(prompt('rm -rf build/'));
    expect(a.choices.length).toBeGreaterThan(0);
    expect(a.signature).not.toBe(b.signature);
  });
});

describe('the mirror matches server/src/lib/prompt.ts (the server re-checks every answer with its own parser)', () => {
  const screens = {
    TRUST, TRUST_ON_YES, TRUST_137, TRUST_REFLOWED, TRUST_GRANTS, TRUST_FLAT, TRUST_QUESTION, NO_HINT, HINT_TOO_FAR, TWO_MARKED, NONE_MARKED, THREE_ROWS, OTHER_LABEL, OTHER_NO,
    NOT_INDENTED, GREATER_MARK, QUOTED, NUMBERED_BELOW, NUMBERED_ABOVE, HINT_NOT_LAST, PERMISSION, EDIT,
  };
  it('both parsers give the same result and signature for every screen', () => {
    for (const [name, s] of Object.entries(screens)) {
      const web = parsePrompt(s), srv = server.parsePrompt(s);
      expect(srv.signature, name).toBe(web.signature);
      expect(srv, name).toEqual(web);
    }
    expect(server.parsePrompt(TRUST).signature).not.toBe(''); // the trust question really is read on both sides
  });
});
