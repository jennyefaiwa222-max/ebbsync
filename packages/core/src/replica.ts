import { applyOp, cloneDoc, docKey, emptyDoc, materialize } from './crdt.js';
import { HybridClock, randomActorId } from './hlc.js';
import type { StorageAdapter, WriteBatch } from './storage/types.js';
import type { Doc, DocState, Op, Scalar } from './types.js';

export interface ReplicaOptions {
  storage: StorageAdapter;
  /** Stable id for this device. Generated and persisted on first open if omitted. */
  actor?: string;
  /** Clock source, injectable for tests. */
  now?: () => number;
}

export type ChangeSource = 'local' | 'remote' | 'ack';

export interface ChangeEvent {
  source: ChangeSource;
  /** Keys (`collection\0docId`) whose visible state may have changed. */
  keys: string[];
}

/**
 * A local copy of the data. Reads and writes are synchronous and work offline;
 * persistence is queued in the background (await `flush()` when you need it on disk).
 *
 * State is kept in two layers:
 *  - `confirmed`: everything the server has acknowledged or sent us
 *  - `pending`  : local ops still in the outbox
 * The visible `view` is confirmed + pending. If the server rejects an op (for example
 * the user lacks permission), it is dropped and the affected document is rebuilt, so
 * the device converges back to what everyone else sees.
 */
export class Replica {
  readonly actor: string;
  private readonly clock: HybridClock;
  private readonly confirmed = new Map<string, DocState>();
  private readonly view = new Map<string, DocState>();
  private pending: Op[] = [];
  private cursors: Record<string, number> = {};
  private listeners = new Set<(event: ChangeEvent) => void>();
  private queue: Promise<void> = Promise.resolve();
  private writeError: unknown = null;

  private constructor(
    private readonly storage: StorageAdapter,
    actor: string,
    now: () => number,
  ) {
    this.actor = actor;
    this.clock = new HybridClock(actor, now);
  }

  static async open(options: ReplicaOptions): Promise<Replica> {
    const state = await options.storage.load();
    const actor = options.actor ?? (state.meta.actor as string | undefined) ?? randomActorId();
    const replica = new Replica(options.storage, actor, options.now ?? Date.now);
    replica.clock.restore(state.meta.lastHlc as string | undefined);
    replica.cursors = { ...((state.meta.cursors as Record<string, number> | undefined) ?? {}) };
    for (const doc of state.docs) replica.confirmed.set(docKey(doc.collection, doc.docId), doc);
    replica.pending = state.pending;
    for (const [key, doc] of replica.confirmed) replica.view.set(key, cloneDoc(doc));
    for (const op of replica.pending) replica.applyToView(op);
    if (state.meta.actor !== actor) replica.persist({ meta: { actor } });
    return replica;
  }

  // ---------------------------------------------------------------- writes

  /** Assign one or more fields (last writer wins per field). Creates the document if needed. */
  set(scope: string, collection: string, docId: string, patch: Record<string, Scalar>): Op[] {
    const ops: Op[] = Object.entries(patch).map(([field, value]) => {
      const hlc = this.clock.tick();
      return { kind: 'set', id: hlc, hlc, actor: this.actor, scope, collection, docId, field, value };
    });
    this.commitLocal(ops);
    return ops;
  }

  /** Add `delta` to a numeric field. Concurrent increments from other devices are all kept. */
  increment(scope: string, collection: string, docId: string, field: string, delta = 1): Op {
    const hlc = this.clock.tick();
    const op: Op = { kind: 'inc', id: hlc, hlc, actor: this.actor, scope, collection, docId, field, delta };
    this.commitLocal([op]);
    return op;
  }

  delete(scope: string, collection: string, docId: string): Op {
    const hlc = this.clock.tick();
    const op: Op = { kind: 'del', id: hlc, hlc, actor: this.actor, scope, collection, docId };
    this.commitLocal([op]);
    return op;
  }

  // ----------------------------------------------------------------- reads

  get(collection: string, docId: string): Doc | undefined {
    const doc = this.view.get(docKey(collection, docId));
    return doc ? materialize(doc) : undefined;
  }

  list(collection: string, filter: { scope?: string } = {}): Doc[] {
    const out: Doc[] = [];
    for (const doc of this.view.values()) {
      if (doc.collection !== collection) continue;
      if (filter.scope !== undefined && doc.scope !== filter.scope) continue;
      const value = materialize(doc);
      if (value) out.push(value);
    }
    return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  subscribe(listener: (event: ChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ------------------------------------------------------- sync plumbing

  get pendingCount(): number {
    return this.pending.length;
  }

  pendingOps(limit = Infinity): Op[] {
    return this.pending.slice(0, limit).map((op) => ({ ...op }));
  }

  cursor(scope: string): number {
    return this.cursors[scope] ?? 0;
  }

  /** Merge ops received from the server and advance the per-scope cursors. */
  applyRemote(ops: Op[], cursors: Record<string, number> = {}): void {
    const changed = new Set<string>();
    const touched = new Map<string, DocState>();
    for (const op of ops) {
      this.clock.receive(op.hlc);
      const key = docKey(op.collection, op.docId);
      const confirmed = this.confirmedDoc(op);
      if (applyOp(confirmed, op)) touched.set(key, confirmed);
      if (this.applyToView(op)) changed.add(key);
    }
    this.cursors = { ...this.cursors, ...cursors };
    this.persist({
      putDocs: [...touched.values()],
      meta: { cursors: this.cursors, ...(ops.length > 0 ? { lastHlc: this.clock.current() } : {}) },
    });
    if (changed.size > 0) this.emit({ source: 'remote', keys: [...changed] });
  }

  /** Record the server's answer to a push. */
  acknowledge(acceptedIds: string[], rejected: { id: string; reason: string }[] = []): void {
    const accepted = new Set(acceptedIds);
    const rejectedIds = new Set(rejected.map((r) => r.id));
    if (accepted.size === 0 && rejectedIds.size === 0) return;

    const touched = new Map<string, DocState>();
    const rebuild = new Set<string>();
    const remaining: Op[] = [];
    for (const op of this.pending) {
      const key = docKey(op.collection, op.docId);
      if (accepted.has(op.id)) {
        const confirmed = this.confirmedDoc(op);
        applyOp(confirmed, op);
        touched.set(key, confirmed);
      } else if (rejectedIds.has(op.id)) {
        rebuild.add(key);
      } else {
        remaining.push(op);
      }
    }
    this.pending = remaining;

    for (const key of rebuild) {
      const base = this.confirmed.get(key);
      const ops = remaining.filter((op) => docKey(op.collection, op.docId) === key);
      if (!base && ops.length === 0) {
        this.view.delete(key);
        continue;
      }
      const doc = base ? cloneDoc(base) : emptyDoc(ops[0]!);
      for (const op of ops) applyOp(doc, op);
      this.view.set(key, doc);
    }

    this.persist({ putDocs: [...touched.values()], removePending: [...accepted, ...rejectedIds] });
    this.emit({ source: 'ack', keys: [...touched.keys(), ...rebuild] });
  }

  /** Resolves once every queued write has reached storage. Rejects if a write failed. */
  async flush(): Promise<void> {
    await this.queue;
    if (this.writeError) throw this.writeError;
  }

  async close(): Promise<void> {
    await this.flush();
    await this.storage.close?.();
  }

  // --------------------------------------------------------------- private

  private commitLocal(ops: Op[]): void {
    if (ops.length === 0) return;
    const keys = new Set<string>();
    for (const op of ops) {
      this.pending.push(op);
      if (this.applyToView(op)) keys.add(docKey(op.collection, op.docId));
    }
    this.persist({ addPending: ops, meta: { lastHlc: ops[ops.length - 1]!.hlc } });
    this.emit({ source: 'local', keys: [...keys] });
  }

  private applyToView(op: Op): boolean {
    const key = docKey(op.collection, op.docId);
    let doc = this.view.get(key);
    if (!doc) {
      doc = emptyDoc(op);
      this.view.set(key, doc);
    }
    return applyOp(doc, op);
  }

  private confirmedDoc(op: Op): DocState {
    const key = docKey(op.collection, op.docId);
    let doc = this.confirmed.get(key);
    if (!doc) {
      doc = emptyDoc(op);
      this.confirmed.set(key, doc);
    }
    return doc;
  }

  private persist(batch: WriteBatch): void {
    // Snapshot now: later in-memory mutations must not leak into this write.
    const snapshot: WriteBatch = {
      ...batch,
      putDocs: batch.putDocs?.map(cloneDoc),
      addPending: batch.addPending?.map((op) => ({ ...op })),
    };
    this.queue = this.queue
      .then(() => this.storage.write(snapshot))
      .catch((err: unknown) => {
        this.writeError = err;
      });
  }

  private emit(event: ChangeEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        console.error('ebbsync listener failed', err);
      }
    }
  }
}
