import type { Replica } from './replica.js';
import type { SyncRequest, SyncResponse } from './types.js';

export type SyncStatus = 'idle' | 'syncing' | 'offline' | 'error';

export interface SyncClientOptions {
  replica: Replica;
  /** Base URL of the sync server, e.g. http://localhost:8787 */
  url: string;
  /** Bearer token. The server decides which scopes it may read and write. */
  token: string;
  /** Scopes to pull. Only these are downloaded to the device (partial sync). */
  scopes: string[];
  /** Poll interval while idle. Default 5000 ms. */
  intervalMs?: number;
  /** Max ops pushed per request. Default 500. */
  batchSize?: number;
  /** Gzip request bodies larger than this many bytes. Default 1024. Set to Infinity to disable. */
  compressAbove?: number;
  fetch?: typeof globalThis.fetch;
}

export interface SyncResult {
  pushed: number;
  pulled: number;
  rejected: { id: string; reason: string }[];
}

export class SyncError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'SyncError';
  }
}

const MAX_BACKOFF_MS = 30_000;

/**
 * Moves ops between a Replica and the server.
 * - pushes the outbox and pulls new ops for each scope in a single round trip
 * - retries with exponential backoff; local writes keep working the whole time
 * - syncs shortly after local changes, on an interval, and when the browser comes online
 */
export class SyncClient {
  private readonly opts: Required<Omit<SyncClientOptions, 'fetch'>> & { fetch: typeof globalThis.fetch };
  private running = false;
  private online = true;
  private inFlight: Promise<SyncResult> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private statusValue: SyncStatus = 'idle';
  private lastErrorValue: Error | null = null;
  private listeners = new Set<(status: SyncStatus) => void>();
  private unsubscribe: (() => void) | null = null;
  private readonly onBrowserOnline = () => this.schedule(0);

  constructor(options: SyncClientOptions) {
    this.opts = {
      intervalMs: 5000,
      batchSize: 500,
      compressAbove: 1024,
      ...options,
      fetch: options.fetch ?? globalThis.fetch.bind(globalThis),
      url: options.url.replace(/\/+$/, ''),
    };
  }

  get status(): SyncStatus {
    return this.statusValue;
  }

  get lastError(): Error | null {
    return this.lastErrorValue;
  }

  onStatus(listener: (status: SyncStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Begin background sync. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.unsubscribe = this.opts.replica.subscribe((event) => {
      if (event.source === 'local') this.schedule(250);
    });
    globalThis.addEventListener?.('online', this.onBrowserOnline);
    this.schedule(0);
  }

  stop(): void {
    this.running = false;
    this.unsubscribe?.();
    this.unsubscribe = null;
    globalThis.removeEventListener?.('online', this.onBrowserOnline);
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Simulate (or reflect) loss of connectivity. While offline no requests are made. */
  setOnline(online: boolean): void {
    this.online = online;
    if (!online) {
      this.setStatus('offline');
    } else {
      this.failures = 0;
      this.setStatus('idle');
      this.schedule(0);
    }
  }

  get isOnline(): boolean {
    return this.online;
  }

  /** Run one full sync now. Concurrent calls share the same run. */
  syncOnce(): Promise<SyncResult> {
    if (this.inFlight) {
      this.again = true;
      return this.inFlight;
    }
    this.inFlight = this.run().finally(() => {
      this.inFlight = null;
      if (this.again) {
        this.again = false;
        this.schedule(0);
      }
    });
    return this.inFlight;
  }

  private async run(): Promise<SyncResult> {
    if (!this.online) throw new SyncError('offline');
    const { replica, scopes, batchSize } = this.opts;
    const result: SyncResult = { pushed: 0, pulled: 0, rejected: [] };
    this.setStatus('syncing');
    try {
      // Keep going until the outbox is empty and the server has nothing more for us.
      for (;;) {
        const ops = replica.pendingOps(batchSize);
        const cursors = Object.fromEntries(scopes.map((s) => [s, replica.cursor(s)]));
        const response = await this.post({ actor: replica.actor, cursors, ops });
        replica.acknowledge(response.accepted, response.rejected);
        replica.applyRemote(response.ops, response.cursors);
        result.pushed += response.accepted.length;
        result.pulled += response.ops.length;
        result.rejected.push(...response.rejected);
        if (!response.more && replica.pendingCount === 0) break;
        if (!this.online) break;
        const progressed =
          response.accepted.length + response.rejected.length > 0 ||
          scopes.some((s) => (response.cursors[s] ?? 0) > (cursors[s] ?? 0));
        if (!progressed) throw new SyncError('server made no progress; stopping to avoid a loop');
      }
      this.failures = 0;
      this.lastErrorValue = null;
      this.setStatus(this.online ? 'idle' : 'offline');
      return result;
    } catch (err) {
      this.failures += 1;
      this.lastErrorValue = err instanceof Error ? err : new Error(String(err));
      this.setStatus(this.online ? 'error' : 'offline');
      throw this.lastErrorValue;
    }
  }

  private async post(body: SyncRequest): Promise<SyncResponse> {
    const json = JSON.stringify(body);
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      authorization: `Bearer ${this.opts.token}`,
    };
    let payload: BodyInit = json;
    if (json.length > this.opts.compressAbove && typeof CompressionStream !== 'undefined') {
      const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'));
      payload = await new Response(stream).arrayBuffer();
      headers['content-encoding'] = 'gzip';
    }
    let res: Response;
    try {
      res = await this.opts.fetch(`${this.opts.url}/v1/sync`, { method: 'POST', headers, body: payload });
    } catch (err) {
      throw new SyncError(`network error: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new SyncError(`server responded ${res.status}: ${text.slice(0, 200)}`, res.status);
    }
    return (await res.json()) as SyncResponse;
  }

  private schedule(delayMs: number): void {
    if (!this.running || !this.online) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.syncOnce()
        .catch(() => undefined)
        .finally(() => {
          if (!this.running) return;
          const backoff =
            this.failures === 0
              ? this.opts.intervalMs
              : Math.min(MAX_BACKOFF_MS, 1000 * 2 ** (this.failures - 1)) * (0.5 + Math.random() / 2);
          if (!this.timer) this.schedule(backoff);
        });
    }, delayMs);
  }

  private setStatus(status: SyncStatus): void {
    if (status === this.statusValue) return;
    this.statusValue = status;
    for (const listener of this.listeners) listener(status);
  }
}
