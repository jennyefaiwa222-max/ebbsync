import type { Op } from '@ebbsync/core';

export interface LogEntry {
  /** Position in the scope's log, starting at 1. Clients use it as their cursor. */
  seq: number;
  op: Op;
}

/** Append-only, per-scope change log. The full history of every change is kept. */
export interface ChangeStore {
  /**
   * Append ops to a scope's log. Ops whose id is already stored are skipped (a client
   * retrying after a lost response must not create duplicates). Resolves once durable.
   */
  append(scope: string, ops: Op[]): Promise<void>;
  /** Entries with seq > after, oldest first. */
  read(scope: string, after: number, limit: number): Promise<LogEntry[]>;
  /** Highest seq in the scope, 0 if empty. */
  head(scope: string): Promise<number>;
  close(): Promise<void>;
}
