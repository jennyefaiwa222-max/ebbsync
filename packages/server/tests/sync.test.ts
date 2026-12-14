import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryStorage, Replica, SyncClient, formatHlc, type Op } from '@ebbsync/core';
import { createSyncServer, DEV_TOKENS, MemoryChangeStore, type SyncServerOptions } from '../src/index.js';

const servers: Server[] = [];

async function startServer(overrides: Partial<SyncServerOptions> = {}) {
  const store = new MemoryChangeStore();
  const server = createSyncServer({ store, tokens: DEV_TOKENS, log: () => {}, ...overrides });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, store };
}

async function device(url: string, token: string, scopes: string[], actor: string, extra = {}) {
  const replica = await Replica.open({ storage: new MemoryStorage(), actor });
  const client = new SyncClient({ replica, url, token, scopes, ...extra });
  return { replica, client };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
});

describe('sync over HTTP', () => {
  it('merges offline sales from two devices without losing any', async () => {
    const { url } = await startServer();
    const a = await device(url, 'dev-device-a-token', ['shop-1'], 'a');
    const b = await device(url, 'dev-device-b-token', ['shop-1'], 'b');

    a.replica.set('shop-1', 'products', 'rice', { name: 'Rice 5kg', price: 12, stock: 20 });
    await a.client.syncOnce();
    await b.client.syncOnce();
    expect(b.replica.get('products', 'rice')?.stock).toBe(20);

    // Both go offline and keep selling.
    a.replica.increment('shop-1', 'products', 'rice', 'stock', -3);
    b.replica.increment('shop-1', 'products', 'rice', 'stock', -2);
    a.replica.set('shop-1', 'products', 'rice', { price: 13 });
    b.replica.set('shop-1', 'products', 'rice', { name: 'Rice (5kg bag)' });

    await a.client.syncOnce();
    await b.client.syncOnce();
    await a.client.syncOnce();

    const expected = { id: 'rice', scope: 'shop-1', name: 'Rice (5kg bag)', price: 13, stock: 15 };
    expect(a.replica.get('products', 'rice')).toEqual(expected);
    expect(b.replica.get('products', 'rice')).toEqual(expected);
    expect(a.replica.pendingCount + b.replica.pendingCount).toBe(0);
  });

  it('rejects writes without permission and rolls them back on the device', async () => {
    const { url } = await startServer();
    const writer = await device(url, 'dev-device-a-token', ['shop-1'], 'w');
    const viewer = await device(url, 'dev-viewer-token', ['shop-1'], 'v');
    writer.replica.set('shop-1', 'products', 'rice', { price: 12 });
    await writer.client.syncOnce();

    viewer.replica.set('shop-1', 'products', 'rice', { price: 1 });
    expect(viewer.replica.get('products', 'rice')?.price).toBe(1); // optimistic
    const result = await viewer.client.syncOnce();
    expect(result.rejected[0]?.reason).toMatch(/forbidden/);
    expect(viewer.replica.get('products', 'rice')?.price).toBe(12); // rolled back
    expect(viewer.replica.pendingCount).toBe(0);
  });

  it('only downloads scopes the device asked for and is allowed to read', async () => {
    const { url } = await startServer();
    const shop1 = await device(url, 'dev-device-a-token', ['shop-1'], 's1');
    const shop2 = await device(url, 'dev-shop-2-token', ['shop-2'], 's2');
    shop1.replica.set('shop-1', 'products', 'rice', { name: 'Rice' });
    shop2.replica.set('shop-2', 'products', 'beans', { name: 'Beans' });
    await shop1.client.syncOnce();
    await shop2.client.syncOnce();
    await shop1.client.syncOnce();
    expect(shop1.replica.list('products').map((d) => d.id)).toEqual(['rice']);
    expect(shop2.replica.list('products').map((d) => d.id)).toEqual(['beans']);

    const snoop = await device(url, 'dev-shop-2-token', ['shop-1'], 'snoop');
    await expect(snoop.client.syncOnce()).rejects.toThrow(/403/);
  });

  it('is idempotent when a response is lost and the client retries', async () => {
    const { url, store } = await startServer();
    let dropNext = true;
    const flakyFetch: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      if (dropNext) {
        dropNext = false;
        throw new Error('connection reset'); // server stored the ops, client never heard back
      }
      return res;
    };
    const a = await device(url, 'dev-device-a-token', ['shop-1'], 'a', { fetch: flakyFetch });
    a.replica.increment('shop-1', 'products', 'rice', 'stock', -1);
    await expect(a.client.syncOnce()).rejects.toThrow(/network/);
    expect(a.replica.pendingCount).toBe(1);
    await a.client.syncOnce();
    expect(a.replica.pendingCount).toBe(0);
    expect(await store.head('shop-1')).toBe(1);
  });

  it('pages through large backlogs and compresses big payloads', async () => {
    const { url } = await startServer({ pullLimit: 100 });
    const encodings: (string | null)[] = [];
    const spyFetch: typeof fetch = async (input, init) => {
      encodings.push(new Headers(init?.headers).get('content-encoding'));
      return fetch(input, init);
    };
    const a = await device(url, 'dev-device-a-token', ['shop-1'], 'a', { fetch: spyFetch, batchSize: 200 });
    for (let i = 0; i < 450; i++) a.replica.set('shop-1', 'products', `p${i}`, { name: `Product ${i}` });
    await a.client.syncOnce();
    expect(encodings).toContain('gzip');

    const b = await device(url, 'dev-device-b-token', ['shop-1'], 'b');
    const result = await b.client.syncOnce();
    expect(result.pulled).toBe(450);
    expect(b.replica.list('products')).toHaveLength(450);
    expect(b.replica.cursor('shop-1')).toBe(450);
  });

  it('keeps paging until caught up, however many pages it takes', async () => {
    const { url } = await startServer({ pullLimit: 5 });
    const a = await device(url, 'dev-device-a-token', ['shop-1'], 'a', { batchSize: 7 });
    for (let i = 0; i < 400; i++) a.replica.increment('shop-1', 'products', 'rice', 'stock', -1);
    await a.client.syncOnce(); // 58 push rounds
    const b = await device(url, 'dev-device-b-token', ['shop-1'], 'b');
    await b.client.syncOnce(); // 80 pull rounds
    expect(b.replica.get('products', 'rice')?.stock).toBe(-400);
  });

  it('rejects ops stamped far in the future', async () => {
    const { url } = await startServer({ maxClockSkewMs: 60_000 });
    const skewed = await Replica.open({
      storage: new MemoryStorage(),
      actor: 'skewed',
      now: () => Date.now() + 24 * 3600 * 1000,
    });
    const client = new SyncClient({ replica: skewed, url, token: 'dev-device-a-token', scopes: ['shop-1'] });
    skewed.set('shop-1', 'products', 'rice', { price: 999 });
    const result = await client.syncOnce();
    expect(result.rejected[0]?.reason).toMatch(/future/);
    expect(skewed.get('products', 'rice')).toBeUndefined();
  });
});

describe('HTTP API', () => {
  it('requires a valid token', async () => {
    const { url } = await startServer();
    const res = await fetch(`${url}/v1/sync`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(401);
  });

  it('validates the request body', async () => {
    const { url } = await startServer();
    const res = await fetch(`${url}/v1/sync`, {
      method: 'POST',
      headers: { authorization: 'Bearer dev-device-a-token' },
      body: JSON.stringify({ actor: 'bad actor!', cursors: {}, ops: [] }),
    });
    expect(res.status).toBe(400);
  });

  it('rejects malformed ops individually', async () => {
    const { url } = await startServer();
    const hlc = formatHlc({ wall: Date.now(), counter: 0, actor: 'a' });
    const good: Op = {
      kind: 'set',
      id: hlc,
      hlc,
      actor: 'a',
      scope: 'shop-1',
      collection: 'c',
      docId: 'd',
      field: 'f',
      value: 1,
    };
    const res = await fetch(`${url}/v1/sync`, {
      method: 'POST',
      headers: { authorization: 'Bearer dev-device-a-token' },
      body: JSON.stringify({ actor: 'a', cursors: {}, ops: [good, { ...good, id: 'x', kind: 'evil' }] }),
    });
    const body = (await res.json()) as { accepted: string[]; rejected: { reason: string }[] };
    expect(body.accepted).toEqual([hlc]);
    expect(body.rejected).toHaveLength(1);
  });

  it('exposes the full change log per scope', async () => {
    const { url } = await startServer();
    const a = await device(url, 'dev-device-a-token', ['shop-1'], 'a');
    a.replica.set('shop-1', 'products', 'rice', { name: 'Rice', price: 12 });
    await a.client.syncOnce();
    const res = await fetch(`${url}/v1/log/shop-1?after=0`, {
      headers: { authorization: 'Bearer dev-viewer-token' },
    });
    const body = (await res.json()) as { head: number; entries: { seq: number; op: Op }[] };
    expect(body.head).toBe(2);
    expect(body.entries.map((e) => e.seq)).toEqual([1, 2]);
  });

  it('answers health checks without auth', async () => {
    const { url } = await startServer();
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
  });
});
