import { describe, it, expect, vi, afterEach } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

const panels: string[] = [];
vi.mock('../layout/dock', () => ({ openPanel: (p: string) => { panels.push(p); }, openTerminal: () => undefined }));
const { default: Shortcuts, typing } = await import('./Shortcuts');

// The render part needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/shell/shortcutsTyping.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

describe('global one-key shortcuts stay out of places that take keys', () => {
  afterEach(() => { document.body.replaceChildren(); });

  it('a canvas that captures keys (Browser window page, live phone screen) counts as typing; a plain one does not', () => {
    const captured = document.createElement('canvas'); captured.setAttribute('data-keys-captured', '');
    const plain = document.createElement('canvas');
    document.body.append(captured, plain);
    expect(typing(captured)).toBe(true);
    expect(typing(plain)).toBe(false);
    expect(typing(document.createElement('textarea'))).toBe(true);
  });

  it('anything inside an open dialog counts as typing (a folder list\'s letters, a radio group\'s arrows); a control on the page does not', () => {
    // As Fluent draws a dialog (New session, Choose a folder): a surface with role="dialog" holding lists, trees and buttons.
    const surface = document.createElement('div'); surface.setAttribute('role', 'dialog');
    const row = document.createElement('li'); row.setAttribute('role', 'listitem'); row.tabIndex = 0;
    const tree = document.createElement('div'); tree.setAttribute('role', 'treeitem');
    const radio = document.createElement('span'); radio.setAttribute('role', 'radio');
    surface.append(row, tree, radio);
    const alert = document.createElement('div'); alert.setAttribute('role', 'alertdialog');
    const confirm = document.createElement('button'); alert.append(confirm);
    const page = document.createElement('button'); // a button on the page itself
    document.body.append(surface, alert, page);
    for (const el of [surface, row, tree, radio, confirm]) expect(typing(el)).toBe(true);
    expect(typing(page)).toBe(false);
    expect(typing(null)).toBe(false);
  });

  it('the page itself (no control has the focus) counts as typing only while a modal dialog is open', () => {
    expect(typing(document.body)).toBe(false);
    const sheet = document.createElement('div'); sheet.setAttribute('role', 'dialog'); // like the cheat sheet: not modal
    document.body.append(sheet);
    expect(typing(document.body)).toBe(false);
    // As Fluent draws New session or Choose a folder: the focused button went away when the folder browser closed.
    const modal = document.createElement('div'); modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true');
    document.body.append(modal);
    expect(typing(document.body)).toBe(true);
    modal.remove();
    const alert = document.createElement('div'); alert.setAttribute('role', 'alertdialog');
    document.body.append(alert);
    expect(typing(document.body)).toBe(true);
    alert.remove();
    expect(typing(document.body)).toBe(false);
  });
});

describe.skipIf(!reactDevBuild)('the shortcuts with a dialog open', () => {
  afterEach(() => { cleanup(); panels.length = 0; document.body.replaceChildren(); });
  const key = (el: Element, k: string) => act(() => { fireEvent.keyDown(el, { key: k }); });

  it('G then F typed in a dialog (a folder list\'s type-ahead) leaves the page alone; on the page it still opens Files', () => {
    render(createElement(Shortcuts));
    const surface = document.createElement('div'); surface.setAttribute('role', 'dialog');
    const row = document.createElement('li'); row.tabIndex = 0; surface.append(row);
    document.body.append(surface);
    key(row, 'g'); key(row, 'f');
    key(row, '?');
    expect(panels).toEqual([]);
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull();
    key(document.body, 'g'); key(document.body, 'f');
    expect(panels).toEqual(['files']);
  });

  it('with a modal dialog open and the focus lost to the page, G then F and ? do nothing; once it closes they work again', () => {
    render(createElement(Shortcuts));
    const modal = document.createElement('div'); modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true');
    document.body.append(modal);
    key(document.body, 'g'); key(document.body, 'f');
    key(document.body, '?');
    expect(panels).toEqual([]);
    expect(document.querySelector('[data-cw-shortcuts]')).toBeNull();
    modal.remove();
    key(document.body, 'g'); key(document.body, 'f');
    expect(panels).toEqual(['files']);
  });

  it('? opens the cheat sheet, and closes it again even while one of its buttons has the focus', () => {
    render(createElement(Shortcuts));
    key(document.body, '?');
    const sheet = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    key(screen.getAllByRole('button', { name: /Close/ })[0], '?');
    expect(sheet.isConnected).toBe(false);
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull();
  });
});
