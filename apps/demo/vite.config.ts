import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const target = process.env.EBB_SERVER_URL ?? 'http://localhost:8787';
const apiProxy = { '/v1': target, '/healthz': target };

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // Use the library source directly so changes show up without a rebuild.
      '@ebbsync/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)),
    },
  },
  // Read VITE_* variables from the repo-root .env.
  envDir: fileURLToPath(new URL('../..', import.meta.url)),
  // Forward API calls to the sync server, so in development the demo only talks to its own
  // origin: no CORS, and it works in browsers that block calls to other localhost ports.
  server: { port: 5173, proxy: apiProxy },
  preview: { proxy: apiProxy },
});
