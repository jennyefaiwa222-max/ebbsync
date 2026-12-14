import type { Op } from '@ebbsync/core';
import type { ChangeStore, LogEntry } from './types.js';

export class MemoryChangeStore implements ChangeStore {
  protected readonly logs = new Map<string, LogEntry[]>();
  protected readonly ids = new Set<string>();

  async append(scope: string, ops: Op[]): Promise<void> {
    this.insert(scope, this.fresh(ops));
  }

  async read(scope: string, after: number, limit: number): Promise<LogEntry[]> {
    const log = this.logs.get(scope) ?? [];
    // seq n lives at index n - 1, so this is a slice, not a scan.
    return log.slice(Math.max(0, after), Math.max(0, after) + limit);
  }

  async head(scope: string): Promise<number> {
    return this.logs.get(scope)?.length ?? 0;
  }

  async close(): Promise<void> {}

  /** Ops not yet stored, deduplicated within the batch too. */
  protected fresh(ops: Op[]): Op[] {
    const seen = new Set<string>();
    return ops.filter((op) => {
      if (this.ids.has(op.id) || seen.has(op.id)) return false;
      seen.add(op.id);
      return true;
    });
  }

  protected insert(scope: string, ops: Op[]): LogEntry[] {
    let log = this.logs.get(scope);
    if (!log) {
      log = [];
      this.logs.set(scope, log);
    }
    const entries = ops.map((op, i) => ({ seq: log.length + i + 1, op }));
    log.push(...entries);
    for (const op of ops) this.ids.add(op.id);
    return entries;
  }
}
