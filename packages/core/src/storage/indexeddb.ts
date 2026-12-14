import { docKey } from '../crdt.js';
import type { DocState, Op } from '../types.js';
import type { PersistedState, StorageAdapter, WriteBatch } from './types.js';

const DOCS = 'docs';
const PENDING = 'pending';
const META = 'meta';

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Browser storage. Every `write` is a single IndexedDB transaction, so a crash
 * or closed tab never leaves the docs and the outbox out of step.
 */
export class IndexedDBStorage implements StorageAdapter {
  private constructor(private readonly db: IDBDatabase) {}

  static async open(name: string, factory: IDBFactory = globalThis.indexedDB): Promise<IndexedDBStorage> {
    if (!factory) throw new Error('IndexedDB is not available in this environment');
    const request = factory.open(name, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore(DOCS);
      // Auto-increment key keeps the outbox in creation order.
      db.createObjectStore(PENDING, { keyPath: 'seq', autoIncrement: true }).createIndex('id', 'op.id', {
        unique: true,
      });
      db.createObjectStore(META);
    };
    return new IndexedDBStorage(await promisify(request));
  }

  async load(): Promise<PersistedState> {
    const tx = this.db.transaction([DOCS, PENDING, META], 'readonly');
    const [docs, pendingRows, metaKeys, metaValues] = await Promise.all([
      promisify(tx.objectStore(DOCS).getAll() as IDBRequest<DocState[]>),
      promisify(tx.objectStore(PENDING).getAll() as IDBRequest<{ seq: number; op: Op }[]>),
      promisify(tx.objectStore(META).getAllKeys()),
      promisify(tx.objectStore(META).getAll()),
    ]);
    const meta: Record<string, unknown> = {};
    metaKeys.forEach((key, i) => (meta[String(key)] = metaValues[i]));
    return { docs, pending: pendingRows.map((row) => row.op), meta };
  }

  async write(batch: WriteBatch): Promise<void> {
    const tx = this.db.transaction([DOCS, PENDING, META], 'readwrite');
    const finished = done(tx);
    const docs = tx.objectStore(DOCS);
    const pending = tx.objectStore(PENDING);
    for (const doc of batch.putDocs ?? []) docs.put(doc, docKey(doc.collection, doc.docId));
    for (const op of batch.addPending ?? []) pending.add({ op });
    for (const id of batch.removePending ?? []) {
      const lookup = pending.index('id').getKey(id);
      lookup.onsuccess = () => {
        if (lookup.result !== undefined) pending.delete(lookup.result);
      };
    }
    for (const [key, value] of Object.entries(batch.meta ?? {})) tx.objectStore(META).put(value, key);
    await finished;
  }

  async close(): Promise<void> {
    this.db.close();
  }

  /** Delete a database, e.g. when a user signs out. */
  static async destroy(name: string, factory: IDBFactory = globalThis.indexedDB): Promise<void> {
    await promisify(factory.deleteDatabase(name));
  }
}
