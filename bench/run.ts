/**
 * Benchmarks. Run with `npm run bench`. Numbers in the README come from this script.
 *
 * 1. merge     : apply N random ops to one replica (CRDT merge cost)
 * 2. converge  : two replicas make N/2 offline edits each, then exchange; check they agree
 * 3. http sync : one device pushes N ops through a real server, another pulls them
 */
import type { AddressInfo } from 'node:net';
import { MemoryStorage, Replica, SyncClient, formatHlc, type Op } from '../packages/core/src/index.js';
import { createSyncServer, DEV_TOKENS, MemoryChangeStore } from '../packages/server/src/index.js';

const N = Number(process.env.BENCH_OPS ?? 100_000);
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');

function randomOps(count: number, actor: string): Op[] {
  const ops: Op[] = [];
  for (let i = 0; i < count; i++) {
    const hlc = formatHlc({ wall: 1_700_000_000_000 + i, counter: 0, actor });
    const docId = `p${i % 1000}`;
    const base = { id: hlc, hlc, actor, scope: 'shop-1', collection: 'products', docId };
    ops.push(
      i % 3 === 0
        ? { ...base, kind: 'set', field: 'price', value: i }
        : { ...base, kind: 'inc', field: 'stock', delta: -1 },
    );
  }
  return ops;
}

async function time<T>(label: string, ops: number, fn: () => Promise<T> | T): Promise<T> {
  const start = performance.now();
  const result = await fn();
  const ms = performance.now() - start;
  console.log(
    `${label.padEnd(44)} ${fmt(ops).padStart(9)} ops  ${ms.toFixed(0).padStart(6)} ms  ${fmt((ops / ms) * 1000).padStart(10)} ops/s`,
  );
  return result;
}

async function main() {
  console.log(`node ${process.version}, ${N.toLocaleString('en-US')} ops\n`);

  const ops = randomOps(N, 'bench');
  const replica = await Replica.open({ storage: new MemoryStorage(), actor: 'reader' });
  await time('merge: apply remote ops to a replica', N, () => replica.applyRemote(ops));

  const a = await Replica.open({ storage: new MemoryStorage(), actor: 'a' });
  const b = await Replica.open({ storage: new MemoryStorage(), actor: 'b' });
  await time('converge: local writes (2 replicas)', N, () => {
    for (let i = 0; i < N / 2; i++) {
      a.increment('shop-1', 'products', `p${i % 1000}`, 'stock', -1);
      b.increment('shop-1', 'products', `p${i % 1000}`, 'stock', -1);
    }
  });
  await time('converge: exchange and merge', N, () => {
    a.applyRemote(b.pendingOps());
    b.applyRemote(a.pendingOps());
  });
  const same = JSON.stringify(a.list('products')) === JSON.stringify(b.list('products'));
  console.log(`${''.padEnd(44)} replicas identical: ${same}`);
  if (!same) process.exitCode = 1;

  const store = new MemoryChangeStore();
  const server = createSyncServer({ store, tokens: DEV_TOKENS, log: () => {} });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const pusher = await Replica.open({ storage: new MemoryStorage(), actor: 'pusher' });
  for (let i = 0; i < N; i++) pusher.increment('shop-1', 'products', `p${i % 1000}`, 'stock', -1);
  const pushClient = new SyncClient({
    replica: pusher,
    url,
    token: 'dev-device-a-token',
    scopes: ['shop-1'],
    batchSize: 2000,
  });
  await time('http: push (gzip, batches of 2000)', N, () => pushClient.syncOnce());

  const puller = await Replica.open({ storage: new MemoryStorage(), actor: 'puller' });
  const pullClient = new SyncClient({
    replica: puller,
    url,
    token: 'dev-device-b-token',
    scopes: ['shop-1'],
  });
  await time('http: pull (pages of 1000)', N, () => pullClient.syncOnce());

  const expected = -N / 1000;
  const ok = puller.list('products').every((p) => p.stock === expected);
  console.log(`${''.padEnd(44)} pulled state correct: ${ok}`);
  if (!ok) process.exitCode = 1;
  server.close();
}

void main();
