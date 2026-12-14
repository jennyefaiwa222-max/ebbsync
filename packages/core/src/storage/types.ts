import type { DocState, Op } from '../types.js';

export interface PersistedState {
  /** Documents as confirmed by the server (or merged from it). */
  docs: DocState[];
  /** Local ops not yet acknowledged by the server, in creation order. */
  pending: Op[];
  meta: Record<string, unknown>;
}

/** One atomic write. Adapters must apply all of it or none of it. */
export interface WriteBatch {
  putDocs?: DocState[];
  addPending?: Op[];
  removePending?: string[];
  meta?: Record<string, unknown>;
}

/** Where a replica keeps its data between sessions. */
export interface StorageAdapter {
  load(): Promise<PersistedState>;
  write(batch: WriteBatch): Promise<void>;
  close?(): Promise<void>;
}
