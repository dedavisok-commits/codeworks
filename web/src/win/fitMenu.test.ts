import { describe, it, expect } from 'vitest';
import { fitMenu, MENU_EDGE } from './fitMenu';

// Long menus fit on the screen (fitMenu.ts): the side of the button with more room, no taller than that room. The case
// that broke (2026-11-23): the window ▾ menu of a window in the bottom row of a 1440-pixel-high screen opened off the top.
describe('fitMenu', () => {
  it('a button low on the screen: the menu opens above it, no taller than the room above', () => {
    const f = fitMenu({ top: 760, bottom: 790 }, 1440, 1);
    expect(f).toEqual({ position: 'above', maxHeight: 760 - MENU_EDGE });
  });

  it('a button near the top (Add window in the ribbon): below it, no taller than the room below', () => {
    const f = fitMenu({ top: 60, bottom: 110 }, 1440, 1);
    expect(f).toEqual({ position: 'below', maxHeight: 1440 - 110 - MENU_EDGE });
  });

  it('equal room on both sides: below', () => {
    expect(fitMenu({ top: 500, bottom: 540 }, 1040, 1).position).toBe('below');
  });

  it('the room is in screen pixels; the height is in the zoomed page\'s pixels (divided by the text size\'s zoom)', () => {
    const f = fitMenu({ top: 760, bottom: 790 }, 1440, 1.2);
    expect(f.position).toBe('above');
    expect(f.maxHeight).toBe(Math.floor((760 - MENU_EDGE) / 1.2));
    // Drawn at the zoom, it takes no more screen pixels than the room.
    expect(f.maxHeight * 1.2).toBeLessThanOrEqual(760 - MENU_EDGE);
  });

  it('never taller than the room, however little there is; a bad zoom counts as none', () => {
    expect(fitMenu({ top: 60, bottom: 90 }, 200, 2)).toEqual({ position: 'below', maxHeight: Math.floor((200 - 90 - MENU_EDGE) / 2) });
    expect(fitMenu({ top: 4, bottom: 1436 }, 1440, 1).maxHeight).toBe(1);
    expect(fitMenu({ top: 760, bottom: 790 }, 1440, 0).maxHeight).toBe(760 - MENU_EDGE);
  });
});
