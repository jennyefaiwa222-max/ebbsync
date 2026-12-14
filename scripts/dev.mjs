#!/usr/bin/env node
// Starts the sync server (auto-reloading) and the demo app together.
// Uses the public dev tokens unless EBB_TOKENS / EBB_TOKENS_FILE is set in .env.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');
const env = { ...process.env };
if (!env.EBB_TOKENS && !env.EBB_TOKENS_FILE) env.EBB_DEV_TOKENS = '1';

const run = (name, args) => {
  const child = spawn('npx', args, {
    env,
    stdio: ['inherit', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
  });
  const prefix = (chunk) =>
    chunk
      .toString()
      .split('\n')
      .filter(Boolean)
      .map((line) => `[${name}] ${line}`)
      .join('\n') + '\n';
  child.stdout.on('data', (c) => process.stdout.write(prefix(c)));
  child.stderr.on('data', (c) => process.stderr.write(prefix(c)));
  return child;
};

const children = [
  run('server', [
    'tsx',
    'watch',
    '--tsconfig',
    'packages/server/tsconfig.json',
    'packages/server/src/main.ts',
  ]),
  run('demo', ['vite', 'apps/demo', '--config', 'apps/demo/vite.config.ts']),
];

const stop = () => children.forEach((c) => c.kill('SIGTERM'));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
children.forEach((c) => c.on('exit', (code) => code && code !== 0 && stop()));
