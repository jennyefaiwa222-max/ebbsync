import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { Replica } from '../src/replica.js';
import { MemoryStorage } from '../src/storage/memory.js';
import { IndexedDBStorage } from '../src/storage/indexeddb.js';

describe('Replica', () => {
  it('reads its own writes immediately, offline', async () => {
    const replica = await Replica.open({ storage: new MemoryStorage(), actor: 'dev1' });
    replica.set('shop', 'products', 'rice', { name: 'Rice 5kg', price: 12, stock: 10 });
    replica.increment('shop', 'products', 'rice', 'stock', -2);
    expect(replica.get('products', 'rice')).toEqual({
      id: 'rice',
      scope: 'shop',
      name: 'Rice 5kg',
      price: 12,
      stock: 8,
    });
    expect(replica.pendingCount).toBe(4);
  });

  it('merges ops from another replica', async () => {
    const a = await Replica.open({ storage: new MemoryStorage(), actor: 'a' });
    const b = await Replica.open({ storage: new MemoryStorage(), actor: 'b' });
    a.set('shop', 'products', 'rice', { stock: 10 });
    b.applyRemote(a.pendingOps(), { shop: 1 });
    a.increment('shop', 'products', 'rice', 'stock', -1);
    b.increment('shop', 'products', 'rice', 'stock', -1);
    a.applyRemote(b.pendingOps());
    b.applyRemote(a.pendingOps());
    expect(a.get('products', 'rice')?.stock).toBe(8);
    expect(b.get('products', 'rice')?.stock).toBe(8);
    expect(b.cursor('shop')).toBe(1);
  });

  it('rolls back ops the server rejects and keeps the rest', async () => {
    const replica = await Replica.open({ storage: new MemoryStorage(), actor: 'a' });
    const [name] = replica.set('shop', 'products', 'rice', { name: 'Rice' });
    replica.acknowledge([name!.id]);
    const [price] = replica.set('shop', 'products', 'rice', { price: 99 });
    const stock = replica.increment('shop', 'products', 'rice', 'stock', 5);
    replica.acknowledge([], [{ id: price!.id, reason: 'forbidden' }]);
    expect(replica.get('products', 'rice')).toEqual({ id: 'rice', scope: 'shop', name: 'Rice', stock: 5 });
    expect(replica.pendingOps().map((op) => op.id)).toEqual([stock.id]);
  });

  it('notifies subscribers', async () => {
    const replica = await Replica.open({ storage: new MemoryStorage(), actor: 'a' });
    const events: string[] = [];
    replica.subscribe((e) => events.push(e.source));
    replica.set('shop', 'products', 'x', { name: 'X' });
    replica.applyRemote([]);
    expect(events).toEqual(['local']);
  });

  it('survives a restart with IndexedDB: docs, outbox, cursors and clock', async () => {
    const name = `test-${Math.random()}`;
    const first = await Replica.open({ storage: await IndexedDBStorage.open(name), actor: 'dev1' });
    const [acked] = first.set('shop', 'products', 'rice', { name: 'Rice' });
    first.acknowledge([acked!.id]);
    const pending = first.increment('shop', 'products', 'rice', 'stock', 3);
    first.applyRemote([], { shop: 7 });
    await first.close();

    const second = await Replica.open({ storage: await IndexedDBStorage.open(name) });
    expect(second.actor).toBe('dev1');
    expect(second.get('products', 'rice')).toMatchObject({ name: 'Rice', stock: 3 });
    expect(second.pendingOps().map((op) => op.id)).toEqual([pending.id]);
    expect(second.cursor('shop')).toBe(7);
    const next = second.increment('shop', 'products', 'rice', 'stock', 1);
    expect(next.hlc > pending.hlc).toBe(true);
    await second.close();
    await IndexedDBStorage.destroy(name);
  });

  it('lists a collection, filtered by scope, without deleted docs', async () => {
    const replica = await Replica.open({ storage: new MemoryStorage(), actor: 'a' });
    replica.set('shop1', 'products', 'a', { name: 'A' });
    replica.set('shop1', 'products', 'b', { name: 'B' });
    replica.set('shop2', 'products', 'c', { name: 'C' });
    replica.delete('shop1', 'products', 'b');
    expect(replica.list('products', { scope: 'shop1' }).map((d) => d.id)).toEqual(['a']);
    expect(replica.list('products').map((d) => d.id)).toEqual(['a', 'c']);
  });
});
