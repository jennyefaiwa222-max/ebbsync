# ebbsync

**An offline-first sync engine for web and mobile apps.** Devices keep working with no connection,
sync in the background when it comes back, and merge conflicting edits automatically, so no sale,
stock change or edit is lost.

[![CI](https://github.com/OWNER/ebbsync/actions/workflows/ci.yml/badge.svg)](https://github.com/OWNER/ebbsync/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

![Two registers in the demo: Register B is offline with changes waiting](docs/screenshot.png)

The demo is a point-of-sale app for a small grocery store with spotty Wi-Fi. Take one register
offline, sell on both, reconnect, and both registers agree on the stock and sales total.

## Features

- **Local-first storage.** Reads and writes are synchronous and instant, and they work with no
  network. Data lives in IndexedDB in the browser (pluggable `StorageAdapter`).
- **Automatic conflict merging** with per-field rules ([ADR 0001](docs/adr/0001-merge-rules.md)):
  - _last-writer-wins_ for fields like name and price, so concurrent edits to different fields
    are both kept
  - _counters_ for stock: sales from every offline device add up, and an inventory count resets the count
    without wiping out later sales
  - _tombstones_ for deletes
- **Hybrid logical clocks** give a total order that respects causality, survive restarts and
  wrong device clocks, and are rejected by the server when too far in the future
  ([ADR 0002](docs/adr/0002-hybrid-logical-clocks.md)).
- **Partial sync and permissions:** data is split into scopes (for example, one per shop). Each
  token can read or write specific scopes, and devices download only what they ask for and are
  allowed to see.
- **Optimistic writes with correct rollback:** if the server rejects an op, the device drops it and
  rebuilds just the affected records ([ADR 0004](docs/adr/0004-confirmed-plus-pending-state.md)).
- **Efficient transport:** push and pull share one round trip, payloads are gzip-compressed,
  large backlogs are paged, and retries are idempotent ([protocol](docs/protocol.md)).
- **Full change history:** an append-only, fsync'd log per scope that doubles as an audit trail
  ([ADR 0003](docs/adr/0003-server-change-log.md)).
- **Background sync** with exponential backoff and jitter, plus a sync on reconnect and shortly
  after each local change.

## How it works

```mermaid
flowchart LR
  subgraph Device["Each device (works offline)"]
    UI[App UI] -- "set / increment / delete" --> R[Replica]
    R -- "instant reads" --> UI
    R <--> DB[(IndexedDB<br/>docs · outbox · cursors)]
    C[SyncClient] --- R
  end
  C -- "POST /v1/sync<br/>outbox + cursors (gzip)" --> S[Sync server]
  S -- "accepted / rejected<br/>+ new ops since cursor" --> C
  S --> A{Token scopes<br/>read / write}
  S <--> L[(Append-only<br/>change log per scope)]
```

1. Every write becomes a small op, for example `{kind: "inc", docId: "milk-gallon", field: "stock", delta: -1, hlc}`.
   It is applied locally at once and queued in the outbox.
2. The client sends the outbox and its per-scope cursors in one request. The server validates and
   authorises each op, appends the accepted ones to the scope's log, and returns everything newer
   than the cursors.
3. Every replica merges ops with the same order-independent rules, so all devices that have seen
   the same ops show the same data.

## Benchmarks

`npm run bench` on Node 22, a 2-vCPU Intel Xeon 2.1 GHz cloud VM, 100,000 ops:

| Scenario                                         | Time   | Throughput     |
| ------------------------------------------------ | ------ | -------------- |
| Merge remote ops into a replica                  | 211 ms | ~474,000 ops/s |
| Two replicas exchange 50k offline edits each     | 249 ms | ~401,000 ops/s |
| HTTP push through the server (gzip, 2,000/batch) | 2.03 s | ~49,000 ops/s  |
| HTTP pull of the full backlog (pages of 1,000)   | 1.19 s | ~84,000 ops/s  |

The script checks that the replicas converge and that the pulled state is correct, and fails if
not. CI runs a smaller version on every push.

## Tech stack

- **Language:** TypeScript (strict), ES modules, npm workspaces
- **Library (`@ebbsync/core`):** no runtime dependencies; IndexedDB and in-memory storage
- **Server (`@ebbsync/server`):** Node's built-in `http` and `zlib`, no framework
- **Demo:** React 19 + Vite
- **Quality:** Vitest (unit, randomised convergence and HTTP integration tests), ESLint, Prettier,
  GitHub Actions
- **Deploy:** Docker (multi-stage) and Docker Compose

## Requirements

- Node.js 22 or newer (`nvm use` reads `.nvmrc`)
- npm 10+
- Docker (optional, for `docker compose up`)

No accounts or API keys are needed.

## Setup

```bash
git clone https://github.com/OWNER/ebbsync.git
cd ebbsync
npm install
cp .env.example .env   # optional for local dev, required for production settings
```

## Run locally

```bash
npm run dev
```

This starts the sync server on http://localhost:8787 (with public development tokens) and the demo
on http://localhost:5173. Open the demo, click **Go offline** on Register B, sell on both registers, then
click **Reconnect**.

Or with Docker:

```bash
docker compose up --build
```

Other commands:

| Command             | What it does                                |
| ------------------- | ------------------------------------------- |
| `npm test`          | All tests                                   |
| `npm run lint`      | ESLint + Prettier check                     |
| `npm run typecheck` | TypeScript across all packages              |
| `npm run build`     | Build library, server and demo into `dist/` |
| `npm start`         | Run the built server (reads `.env`)         |
| `npm run bench`     | Benchmarks (set `BENCH_OPS` to change size) |

## Use the library

```ts
import { IndexedDBStorage, Replica, SyncClient } from '@ebbsync/core';

const replica = await Replica.open({ storage: await IndexedDBStorage.open('my-shop') });
const sync = new SyncClient({ replica, url: 'https://sync.example.com', token, scopes: ['shop-1'] });
sync.start();

replica.set('shop-1', 'products', 'milk-gallon', { name: 'Whole milk, 1 gallon', price: 4.29, stock: 36 });
replica.increment('shop-1', 'products', 'milk-gallon', 'stock', -1); // a sale
replica.get('products', 'milk-gallon'); // { id, scope, name, price, stock: 35 }
replica.subscribe(() => render()); // fires on local and remote changes
```

## Deploy

The server is a single container that stores its log in `/data`:

```bash
docker build --target server -t ebbsync-server .
docker run -p 8787:8787 -v ebbsync-data:/data \
  -e EBB_TOKENS='{"<long-random-token>":{"name":"register-1","scopes":{"shop-1":"write"}}}' \
  -e EBB_CORS_ORIGIN=https://your-app.example.com \
  ebbsync-server
```

Put it behind HTTPS (any reverse proxy or a platform like Fly.io, Railway or Render), mount a
persistent volume at `/data`, and generate tokens with `openssl rand -hex 32`. The file-backed log
suits a single instance; for multiple instances, implement `ChangeStore` on Postgres (see ADR 0003).

The demo is static files (`apps/demo/dist`) and can go on any static host. Set `VITE_SYNC_URL` at
build time.

## Environment variables

| Name                                                              | Purpose                                                              | Where to get it                   |
| ----------------------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------- |
| `PORT`                                                            | Server port (default `8787`)                                         | Your choice                       |
| `HOST`                                                            | Interface to bind (default `0.0.0.0`)                                | Your choice                       |
| `EBB_DATA_DIR`                                                    | Folder for the change log; empty = in-memory                         | Your choice / mounted volume      |
| `EBB_TOKENS`                                                      | JSON map of token → `{ name, scopes: { scope: "read" \| "write" } }` | Generate: `openssl rand -hex 32`  |
| `EBB_TOKENS_FILE`                                                 | Path to a JSON file with the same shape (instead of `EBB_TOKENS`)    | Your choice                       |
| `EBB_DEV_TOKENS`                                                  | `1` = use the public demo tokens. **Local development only**         | —                                 |
| `EBB_CORS_ORIGIN`                                                 | Browser origin allowed to call the server (default `*`)              | Your app's URL                    |
| `EBB_MAX_CLOCK_SKEW_MS`                                           | Reject ops stamped further in the future (default 10 min)            | Your choice                       |
| `EBB_MAX_BODY_BYTES`                                              | Max request size after decompression (default 5 MB)                  | Your choice                       |
| `VITE_SYNC_URL`                                                   | Server URL the demo calls (build time)                               | Where you deployed the server     |
| `VITE_SCOPE`                                                      | Scope the demo registers use (default `shop-1`)                      | Must match a scope in your tokens |
| `VITE_CURRENCY`                                                   | ISO currency code for prices (default `USD`)                         | Your choice                       |
| `VITE_DEVICE_A_TOKEN`, `VITE_DEVICE_B_TOKEN`, `VITE_VIEWER_TOKEN` | Tokens the demo registers and change-log panel use                   | From `EBB_TOKENS`                 |

## Project structure

```
ebbsync/
├── packages/
│   ├── core/            @ebbsync/core: replica, merge rules, clock, storage, sync client
│   │   ├── src/
│   │   └── tests/       unit + randomised convergence tests
│   └── server/          @ebbsync/server: HTTP sync API, auth, change-log stores
│       ├── src/
│       └── tests/       HTTP integration tests (two devices, permissions, retries, paging)
├── apps/demo/           React point-of-sale demo with two registers
├── bench/               benchmarks
├── docs/
│   ├── adr/             architecture decision records
│   └── protocol.md      wire protocol
├── scripts/dev.mjs      runs server + demo together
├── Dockerfile           build, server and demo targets
└── docker-compose.yml
```

## Roadmap

- Log compaction with snapshots for fast bootstrap of new devices
- Postgres `ChangeStore` for multi-instance deployments
- WebSocket push so devices get changes without polling
- React Native storage adapter (SQLite)
- Server time in responses so devices can warn about wrong clocks

## License

[MIT](LICENSE)
