# ADR 0003: Append-only change log per scope, with numeric cursors

- Status: accepted
- Date: 2026-12-05

## Context

The server must let each device fetch "everything since I last asked", only for the data it is
allowed to see, and must be safe to retry on flaky networks.

## Decision

- Every accepted op is appended to the log of its **scope** (a shop, a team, a tenant) and gets a
  per-scope sequence number. The server never updates or deletes log entries.
- A device stores one cursor per scope (the last sequence number it has seen). A pull returns the
  entries after the cursor, in pages of at most 1,000 ops, with `more: true` when there are more.
- **Push and pull share one request** (`POST /v1/sync`), so one round trip both uploads the outbox
  and downloads new changes. On a slow 2G/3G link, round trips cost more than bytes.
- **Idempotency:** ops are stored by id; resending an op that is already stored is accepted and
  skipped. A client that lost the response simply retries.
- The device's own ops are filtered out of the pull (it already has them) but its cursor still
  advances past them.
- Storage is an interface (`ChangeStore`). The shipped implementations are in-memory and an
  fsync'd JSON-lines file (with recovery from a torn last line after a crash).

## Consequences

- Partial sync and permissions are both enforced at the scope level, which is cheap and easy to
  reason about. Finer-grained rules (per collection or field) can be added in the push validator.
- The log keeps every change, which gives a full audit history (`GET /v1/log/:scope`), but grows
  without bound. Compaction (snapshot + truncate, with new devices bootstrapping from the
  snapshot) is on the roadmap.
- The file store suits a single server node. For more than one node, implement `ChangeStore` on
  Postgres: a `(scope, seq)` primary key with sequence numbers allocated inside the insert
  transaction keeps the same contract.
