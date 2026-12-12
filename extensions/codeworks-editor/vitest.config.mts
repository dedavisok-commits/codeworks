import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    // The editor API exists only inside the editor's extension host: tests use a hand-made stand-in.
    alias: { vscode: fileURLToPath(new URL('./test/vscodeStub.ts', import.meta.url)) },
  },
  test: { include: ['test/**/*.test.ts'], environment: 'node' },
});
