import { cloneDoc, docKey } from '../crdt.js';
import type { DocState, Op } from '../types.js';
import type { PersistedState, StorageAdapter, WriteBatch } from './types.js';

/** Non-persistent storage for tests, servers and short-lived replicas. */
export class MemoryStorage implements StorageAdapter {
  private docs = new Map<string, DocState>();
  private pending = new Map<string, Op>();
  private meta: Record<string, unknown> = {};

  async load(): Promise<PersistedState> {
    return {
      docs: [...this.docs.values()].map(cloneDoc),
      pending: [...this.pending.values()].map((op) => ({ ...op })),
      meta: structuredClone(this.meta),
    };
  }

  async write(batch: WriteBatch): Promise<void> {
    for (const doc of batch.putDocs ?? []) this.docs.set(docKey(doc.collection, doc.docId), cloneDoc(doc));
    for (const op of batch.addPending ?? []) this.pending.set(op.id, { ...op });
    for (const id of batch.removePending ?? []) this.pending.delete(id);
    if (batch.meta) Object.assign(this.meta, structuredClone(batch.meta));
  }
}
