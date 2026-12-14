#!/usr/bin/env node
import { createSyncServer } from './app.js';
import { loadConfig } from './config.js';
import { FileChangeStore } from './store/file.js';
import { MemoryChangeStore } from './store/memory.js';
import type { ChangeStore } from './store/types.js';

const config = loadConfig();
const store: ChangeStore = config.dataDir
  ? await FileChangeStore.open(config.dataDir)
  : new MemoryChangeStore();

if (config.usingDevTokens) {
  console.warn('WARNING: EBB_DEV_TOKENS=1 — using public development tokens. Never do this in production.');
}
if (!config.dataDir) {
  console.warn('WARNING: EBB_DATA_DIR is not set — changes are kept in memory and lost on restart.');
}

const server = createSyncServer({
  store,
  tokens: config.tokens,
  corsOrigin: config.corsOrigin,
  maxClockSkewMs: config.maxClockSkewMs,
  maxBodyBytes: config.maxBodyBytes,
});

server.listen(config.port, config.host, () => {
  console.log(`ebbsync server listening on http://${config.host}:${config.port}`);
});

const shutdown = (signal: string) => {
  console.log(`${signal} received, shutting down`);
  server.close(() => {
    void store.close().then(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
