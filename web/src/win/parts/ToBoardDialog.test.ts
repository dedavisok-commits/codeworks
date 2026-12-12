import { describe, it, expect } from 'vitest';
import { boardNameFor, BOARD_NAME_RE } from './ToBoardDialog';

describe('boardNameFor (the Browser window\'s "To Design board")', () => {
  it('turns the page title (or its address) into an allowed board name that is not taken yet', () => {
    expect(boardNameFor('Work Orders — Orders', 'https://prodbox.tail0000.ts.net/workorders.php', [])).toBe('Work Orders Orders');
    expect(boardNameFor('', 'http://10.20.30.40/test/demo/', [])).toBe('10 20 30 40 test demo');
    expect(boardNameFor('Work Orders', 'x', ['work orders', 'Work Orders 2'])).toBe('Work Orders 3');
    expect(boardNameFor('!!!', 'not an address', [])).toBe('page');
    for (const t of ['Ünïcode ☃ page', '  ---odd---  ', 'a'.repeat(200), '_lead']) expect(BOARD_NAME_RE.test(boardNameFor(t, '', []))).toBe(true);
  });
});
