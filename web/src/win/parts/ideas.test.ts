import { describe, it, expect } from 'vitest';
import { findAgain, ideasUrl, sendText, type Idea } from './ideas';

const idea = (title: string, details = ''): Idea => ({ key: `k-${title}`, title, note: '', by: null, added: null, kept: null, size: null, details });

describe('Future ideas helpers', () => {
  it('Send to Claude: the title on a line of its own, then the details; an idea without details is the title alone', () => {
    expect(sendText(idea('Drag a window to the other monitor', '\nBasic version first.\nThen docking.\n\n'))).toBe("Let's work on this idea from Future ideas: Drag a window to the other monitor\n\nBasic version first.\nThen docking.");
    expect(sendText(idea('Dark mode for the board', '   '))).toBe("Let's work on this idea from Future ideas: Dark mode for the board");
  });

  it('finds an idea again after the list changed only when it is surely the same one: unchanged and moved, or the one with its title, author and date', () => {
    const noted = (title: string, key: string, added: string, details = ''): Idea => ({ ...idea(title, details), key, note: `Added ${added} by the owner`, by: 'the owner', added });
    const board = noted('Dark mode', 'k1', '2026-10-12', 'the board');
    const menus = noted('Dark mode', 'k2', '2026-10-13', 'the menus');
    // Unchanged, only moved (identical copies: the nearest).
    expect(findAgain([idea('A'), board, menus], board, 0)).toBe(1);
    expect(findAgain([board, idea('A'), board], board, 2)).toBe(2);
    // Changed on disk (its details): the one idea with its title, by the same one on the same day.
    expect(findAgain([idea('A'), { ...menus, key: 'k2b', details: 'Claude added this' }, board], menus, 0)).toBe(1);
    // Removed while another idea of the same title stays: never that other one (the review's case).
    expect(findAgain([board], menus, 1)).toBeNull();
    // Two that could be it: it can't tell which, so none.
    expect(findAgain([{ ...menus, key: 'x1' }, { ...menus, key: 'x2' }], menus, 0)).toBeNull();
    // Renamed or gone; an idea without a note goes by its title alone.
    expect(findAgain([idea('B')], idea('Gone'), 0)).toBeNull();
    expect(findAgain([idea('C'), { ...idea('B'), key: 'other' }], idea('B'), 0)).toBe(1);
    expect(findAgain([], idea('A'), 0)).toBeNull();
  });

  it('asks for the project given, whole or just its hash', () => {
    expect(ideasUrl('/srv/www/my app')).toBe('/api/ideas?project=%2Fsrv%2Fwww%2Fmy%20app');
    expect(ideasUrl('/srv/www/test', true)).toBe('/api/ideas?project=%2Fsrv%2Fwww%2Ftest&hashOnly=1');
  });
});
