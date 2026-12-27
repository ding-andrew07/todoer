import { tmpdir } from 'node:os';
import { join } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { serviceWorker } from './scripts/service-worker-plugin.ts';

const api = process.env.TODOER_API ?? 'http://127.0.0.1:4500';
const port = Number(process.env.PORT ?? 5173);

export default defineConfig({
  root: import.meta.dirname,
  // One per port, so dev servers running side by side do not disturb each other.
  cacheDir: join(tmpdir(), `todoer-vite-${port}`),
  plugins: [react(), serviceWorker()],
  build: { target: 'es2023' },
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    proxy: {
      '/api': {
        target: api,
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyReq', (outgoing, incoming) => {
            // The server refuses foreign origins. Only the dev page itself may pass as same-origin,
            // so another website still cannot reach the data through this proxy.
            const { origin, host } = incoming.headers;
            if (origin !== undefined && origin === `http://${host}`) outgoing.setHeader('origin', new URL(api).origin);
          });
        },
      },
    },
  },
});
