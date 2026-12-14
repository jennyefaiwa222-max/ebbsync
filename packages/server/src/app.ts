import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { parseHlc, validateOp, type Op, type SyncRequest, type SyncResponse } from '@ebbsync/core';
import { canRead, canWrite, TokenAuth, type Principal, type TokenConfig } from './auth.js';
import type { ChangeStore } from './store/types.js';

const gunzipAsync = promisify(gunzip);
const gzipAsync = promisify(gzip);

export interface SyncServerOptions {
  store: ChangeStore;
  tokens: TokenConfig;
  corsOrigin?: string;
  maxClockSkewMs?: number;
  maxBodyBytes?: number;
  /** Max ops returned per sync response (across all scopes). */
  pullLimit?: number;
  /** Max ops accepted per sync request. */
  pushLimit?: number;
  now?: () => number;
  log?: (entry: Record<string, unknown>) => void;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const ACTOR = /^[A-Za-z0-9_]{1,64}$/;
const SCOPE = /^[A-Za-z0-9_.:-]{1,128}$/;

export function createSyncHandler(options: SyncServerOptions) {
  const {
    store,
    corsOrigin = '*',
    maxClockSkewMs = 10 * 60 * 1000,
    maxBodyBytes = 5 * 1024 * 1024,
    pullLimit = 1000,
    pushLimit = 5000,
    now = Date.now,
    log = (entry) => console.log(JSON.stringify(entry)),
  } = options;
  const auth = new TokenAuth(options.tokens);

  async function readBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > maxBodyBytes) throw new HttpError(413, 'request body too large');
      chunks.push(chunk);
    }
    let raw = Buffer.concat(chunks);
    const encoding = req.headers['content-encoding'];
    if (encoding === 'gzip') {
      try {
        // maxOutputLength guards against decompression bombs.
        raw = await gunzipAsync(raw, { maxOutputLength: maxBodyBytes });
      } catch {
        throw new HttpError(413, 'invalid or oversized gzip body');
      }
    } else if (encoding && encoding !== 'identity') {
      throw new HttpError(415, `unsupported content-encoding: ${encoding}`);
    }
    try {
      return JSON.parse(raw.toString('utf8'));
    } catch {
      throw new HttpError(400, 'body is not valid JSON');
    }
  }

  async function send(
    req: IncomingMessage,
    res: ServerResponse,
    status: number,
    body: unknown,
  ): Promise<void> {
    let payload: Buffer = Buffer.from(JSON.stringify(body));
    const headers: Record<string, string> = { 'content-type': 'application/json', vary: 'accept-encoding' };
    if (payload.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
      payload = await gzipAsync(payload);
      headers['content-encoding'] = 'gzip';
    }
    res.writeHead(status, { ...headers, 'content-length': String(payload.length) });
    res.end(payload);
  }

  function parseSyncRequest(body: unknown): SyncRequest {
    if (typeof body !== 'object' || body === null) throw new HttpError(400, 'body must be an object');
    const { actor, cursors, ops } = body as Record<string, unknown>;
    if (typeof actor !== 'string' || !ACTOR.test(actor)) throw new HttpError(400, 'invalid actor');
    if (typeof cursors !== 'object' || cursors === null || Array.isArray(cursors)) {
      throw new HttpError(400, 'cursors must be an object');
    }
    for (const [scope, cursor] of Object.entries(cursors)) {
      if (!SCOPE.test(scope) || !Number.isSafeInteger(cursor) || (cursor as number) < 0) {
        throw new HttpError(400, `invalid cursor for scope ${scope}`);
      }
    }
    if (!Array.isArray(ops)) throw new HttpError(400, 'ops must be an array');
    if (ops.length > pushLimit) throw new HttpError(413, `at most ${pushLimit} ops per request`);
    return { actor, cursors: cursors as Record<string, number>, ops: ops as Op[] };
  }

  async function handleSync(principal: Principal, request: SyncRequest): Promise<SyncResponse> {
    for (const scope of Object.keys(request.cursors)) {
      if (!canRead(principal, scope)) throw new HttpError(403, `no read access to scope ${scope}`);
    }

    // ---- push
    const accepted: string[] = [];
    const rejected: { id: string; reason: string }[] = [];
    const byScope = new Map<string, Op[]>();
    const horizon = now() + maxClockSkewMs;
    for (const raw of request.ops) {
      const id = typeof (raw as { id?: unknown })?.id === 'string' ? (raw as Op).id : '';
      const invalid = validateOp(raw);
      let reason: string | null = invalid;
      if (!reason && raw.actor !== request.actor) reason = 'actor does not match request';
      else if (!reason && !canWrite(principal, raw.scope)) reason = 'forbidden: no write access to scope';
      else if (!reason && parseHlc(raw.hlc).wall > horizon) reason = 'timestamp too far in the future';
      if (reason) {
        rejected.push({ id, reason });
        continue;
      }
      const list = byScope.get(raw.scope) ?? [];
      list.push(raw);
      byScope.set(raw.scope, list);
    }
    for (const [scope, ops] of byScope) {
      await store.append(scope, ops);
      accepted.push(...ops.map((op) => op.id));
    }

    // ---- pull
    const ops: Op[] = [];
    const cursors: Record<string, number> = {};
    let more = false;
    let budget = pullLimit;
    for (const [scope, after] of Object.entries(request.cursors)) {
      const entries = budget > 0 ? await store.read(scope, after, budget) : [];
      budget -= entries.length;
      const last = entries.length > 0 ? entries[entries.length - 1]!.seq : after;
      cursors[scope] = last;
      // The client already has its own ops; skip them but still advance its cursor.
      for (const entry of entries) if (entry.op.actor !== request.actor) ops.push(entry.op);
      if (last < (await store.head(scope))) more = true;
    }
    return { cursors, ops, accepted, rejected, more };
  }

  async function handleLog(principal: Principal, scope: string, url: URL) {
    if (!SCOPE.test(scope)) throw new HttpError(400, 'invalid scope');
    if (!canRead(principal, scope)) throw new HttpError(403, `no read access to scope ${scope}`);
    const after = Number(url.searchParams.get('after') ?? 0);
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 100), 1000);
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1) {
      throw new HttpError(400, 'invalid after/limit');
    }
    return { entries: await store.read(scope, after, limit), head: await store.head(scope) };
  }

  return async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const started = performance.now();
    res.setHeader('access-control-allow-origin', corsOrigin);
    res.setHeader('access-control-allow-headers', 'authorization, content-type, content-encoding');
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    res.setHeader('access-control-max-age', '600');
    const url = new URL(req.url ?? '/', 'http://localhost');
    let status = 200;
    let extra: Record<string, unknown> = {};
    try {
      if (req.method === 'OPTIONS') {
        status = 204;
        res.writeHead(204).end();
        return;
      }
      if (req.method === 'GET' && url.pathname === '/healthz') {
        await send(req, res, 200, { ok: true });
        return;
      }
      const principal = auth.authenticate(req.headers.authorization);
      if (url.pathname === '/v1/sync' && req.method === 'POST') {
        if (!principal) throw new HttpError(401, 'missing or invalid token');
        const result = await handleSync(principal, parseSyncRequest(await readBody(req)));
        extra = {
          principal: principal.name,
          pushed: result.accepted.length,
          rejected: result.rejected.length,
          pulled: result.ops.length,
        };
        await send(req, res, 200, result);
        return;
      }
      const logMatch = /^\/v1\/log\/([^/]+)$/.exec(url.pathname);
      if (logMatch && req.method === 'GET') {
        if (!principal) throw new HttpError(401, 'missing or invalid token');
        await send(req, res, 200, await handleLog(principal, decodeURIComponent(logMatch[1]!), url));
        return;
      }
      throw new HttpError(404, 'not found');
    } catch (err) {
      status = err instanceof HttpError ? err.status : 500;
      const message = err instanceof HttpError ? err.message : 'internal error';
      if (status === 500) extra.error = err instanceof Error ? err.stack : String(err);
      if (!res.headersSent) await send(req, res, status, { error: message });
      else res.end();
    } finally {
      if (url.pathname !== '/healthz') {
        log({
          method: req.method,
          path: url.pathname,
          status: res.statusCode || status,
          ms: Math.round(performance.now() - started),
          ...extra,
        });
      }
    }
  };
}

export function createSyncServer(options: SyncServerOptions): Server {
  const handler = createSyncHandler(options);
  return createServer((req, res) => {
    void handler(req, res);
  });
}
