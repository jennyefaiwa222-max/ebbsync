import { mkdir, open, readFile, truncate, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { Op } from '@ebbsync/core';
import { MemoryChangeStore } from './memory.js';

/**
 * Durable store: an append-only JSON-lines file, replayed into memory on start.
 * Writes are serialised and fsync'd before the server acknowledges them.
 *
 * Good for a single node and up to a few million ops. Swap in a Postgres
 * implementation of `ChangeStore` for multi-node deployments (see docs/adr/0003).
 */
export class FileChangeStore extends MemoryChangeStore {
  private queue: Promise<void> = Promise.resolve();

  private constructor(
    private readonly handle: FileHandle,
    private readonly fsync: boolean,
  ) {
    super();
  }

  static async open(dir: string, options: { fsync?: boolean } = {}): Promise<FileChangeStore> {
    await mkdir(dir, { recursive: true });
    const path = join(dir, 'changes.jsonl');
    let existing = '';
    try {
      const bytes = await readFile(path);
      // Drop a torn final line left by a crash mid-write, so new appends start on a clean line.
      const end = bytes.lastIndexOf(0x0a) + 1;
      if (end < bytes.length) await truncate(path, end);
      existing = bytes.subarray(0, end).toString('utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    const handle = await open(path, 'a');
    const store = new FileChangeStore(handle, options.fsync ?? true);
    store.replay(existing);
    return store;
  }

  override async append(scope: string, ops: Op[]): Promise<void> {
    const run = this.queue.then(async () => {
      const fresh = this.fresh(ops);
      if (fresh.length === 0) return;
      const head = this.logs.get(scope)?.length ?? 0;
      const lines = fresh.map((op, i) => JSON.stringify({ seq: head + i + 1, op })).join('\n') + '\n';
      await this.handle.write(lines);
      if (this.fsync) await this.handle.datasync();
      this.insert(scope, fresh);
    });
    // Keep the queue alive after a failure; the caller still sees the error.
    this.queue = run.catch(() => undefined);
    return run;
  }

  override async close(): Promise<void> {
    await this.queue;
    await this.handle.close();
  }

  private replay(text: string): void {
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (!line.trim()) continue;
      let entry: { seq: number; op: Op };
      try {
        entry = JSON.parse(line) as { seq: number; op: Op };
      } catch (err) {
        throw new Error(`Corrupt change log at line ${i + 1}: ${(err as Error).message}`, { cause: err });
      }
      this.insert(entry.op.scope, [entry.op]);
    }
  }
}
