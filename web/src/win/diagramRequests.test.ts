import { describe, it, expect } from 'vitest';
import { nameOfDiagramPath, useDiagramRequest } from './diagramRequests';

describe('diagram requests', () => {
  it('opens a request once and remembers which one was handled', () => {
    useDiagramRequest.getState().open({ project: '/p', path: 'docs/diagrams/login.mmd' });
    const r = useDiagramRequest.getState().req!;
    expect(r).toMatchObject({ project: '/p', path: 'docs/diagrams/login.mmd' });
    useDiagramRequest.getState().done(r.seq);
    expect(useDiagramRequest.getState().handled).toBe(r.seq);
  });
  it('names a diagram from its project-relative path', () => {
    expect(nameOfDiagramPath('docs/diagrams/login.mmd')).toBe('login');
    expect(nameOfDiagramPath('./docs/diagrams/my flow-2.mmd')).toBe('my flow-2');
    expect(nameOfDiagramPath('docs/diagrams/sub/x.mmd')).toBeNull();
    expect(nameOfDiagramPath('docs/diagrams/x.layout.json')).toBeNull();
    expect(nameOfDiagramPath('README.md')).toBeNull();
  });
});
