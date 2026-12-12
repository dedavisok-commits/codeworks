import { DiffEditor } from '@monaco-editor/react';
import '../../panels/Files/monaco';
import { useApp } from '../../store/app';

/** One file of an own copy, as it was where the copy started (left) and as it is now (right). Loaded only when shown (Monaco is big). */
export default function CopyDiff({ original, modified, path }: { original: string; modified: string; path: string }) {
  const settings = useApp((s) => s.settings);
  return (
    <div className="files-editor" data-testid="own-copy-diff" style={{ minHeight: 240, flex: 1 }}>
      <DiffEditor original={original} modified={modified} theme={settings?.theme === 'light' ? 'vs' : 'vs-dark'}
        originalModelPath={`own-copy-orig:${path}`} modifiedModelPath={`own-copy-mod:${path}`}
        options={{ readOnly: true, renderSideBySide: true, automaticLayout: true, minimap: { enabled: false }, fontSize: settings?.fontSize ?? 13, originalEditable: false }} />
    </div>
  );
}
