import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// The fit check's page (e2e/fit/): the real Mark up editors, nothing else, served on their own for a real Chromium. No proxy:
// nothing here may reach a CodeWorks; the spec answers every /api request in the browser itself.
const web = fileURLToPath(new URL('..', import.meta.url));
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  define: { __CW_EDITION__: JSON.stringify('home') },
  plugins: [react()],
  server: { port: Number(process.env.CW_FIT_PORT ?? 5191), strictPort: true, host: '127.0.0.1', fs: { allow: [web] } },
  logLevel: 'warn',
});
