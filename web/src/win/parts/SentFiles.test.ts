import { describe, it, expect, afterEach } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { FluentProvider, webDarkTheme } from '@fluentui/react-components';
import { SentFiles, sentFileUrl, type SentFile } from './SentFiles';

// React's production build (NODE_ENV=production, as in this server's shell) cannot run act(), so these need
// NODE_ENV=test:  cd web && NODE_ENV=test npx vitest run src/win/parts/SentFiles.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';
const SID = '5c412996-3541-43ad-a1da-cd765f3c6574';
afterEach(cleanup);
const show = (files: SentFile[]) => render(createElement(FluentProvider, { theme: webDarkTheme }, createElement(SentFiles, { sessionId: SID, files })));

describe.skipIf(!reactDevBuild)('SentFiles (pictures Claude sent with SendUserFile)', () => {
  it('shows a sent image inline with its caption; Open and Save use the sent-file route', () => {
    show([{ tool: 'toolu_1', index: 0, name: 'sketch.png', path: '/tmp/x/sketch.png', caption: 'Sketch: Rules tab' }]);
    expect(screen.getByText('Sketch: Rules tab')).toBeTruthy();
    const url = `/api/history/${SID}/sent-file?tool=toolu_1&i=0`;
    expect(sentFileUrl(SID, { tool: 'toolu_1', index: 0 })).toBe(url);
    expect(screen.getByRole('img', { name: 'Sketch: Rules tab' }).getAttribute('src')).toBe(url);
    expect(screen.getByRole('link', { name: /Save/ }).getAttribute('download')).toBe('sketch.png');
    expect(screen.getByRole('link', { name: /Open/ }).getAttribute('href')).toBe(url);
  });

  it('groups files per send, shows other files as a chip, and says when a file is gone', () => {
    show([
      { tool: 'toolu_1', index: 0, name: 'a.png', path: '/tmp/a.png', caption: 'First' },
      { tool: 'toolu_2', index: 0, name: 'notes.pdf', path: '/tmp/notes.pdf', caption: 'Second' },
    ]);
    expect(screen.getAllByRole('figure')).toHaveLength(2);
    expect(screen.getByText('notes.pdf')).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'Second' })).toBeNull();
    fireEvent.error(screen.getByRole('img', { name: 'First' }));
    expect(screen.getByText(/a\.png is no longer on this server/)).toBeTruthy();
  });
});
