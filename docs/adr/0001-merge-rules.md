# ADR 0001: Per-field merge rules instead of a general-purpose CRDT library

- Status: accepted
- Date: 2026-12-05

## Context

Devices edit the same records while offline and must converge to the same state without a
central lock and without asking the user to resolve conflicts. The target apps are business
records (products, stock, sales, customers), not collaborative rich text.

Options considered:

1. **Automerge / Yjs.** Full document CRDTs with rich-text and list support. Powerful, but they
   bring a binary format, a large bundle, opaque history, and features (sequence CRDTs for text)
   that record-style data doesn't need. Server-side authorisation per field is also harder when
   changes are encoded as opaque binary updates.
2. **Server-authoritative last-write-wins rows.** Simple, but a whole-row overwrite loses
   concurrent edits to different fields, and counters (stock) lose sales.
3. **Small set of field-level CRDTs over a plain op log.** Each op touches one field and carries a
   hybrid logical clock timestamp.

## Decision

Option 3, with three op kinds:

| Op    | Rule                                                                 | Used for                 |
| ----- | -------------------------------------------------------------------- | ------------------------ |
| `set` | Last-writer-wins register per field, ordered by HLC                  | names, prices, flags     |
| `inc` | Counter: latest `set` value (or 0) plus every `inc` stamped after it | stock, balances, tallies |
| `del` | Tombstone; hidden unless a field is written after the delete         | removing records         |

The `set` + `inc` combination gives the semantics stores need: an inventory count ("there are 40") resets
the count and wipes out older sales, while sales rung up after the count on other offline
devices still count. Increments older than the latest `set` can never matter again, so they are
pruned, which keeps counter state bounded.

All rules are pure functions of the _set_ of ops: order and duplicates don't matter. A randomised
test (`packages/core/tests/crdt.test.ts`) applies 200 × 40 random ops in shuffled orders with
duplicates and checks every replica ends identical.

## Consequences

- Ops are small, human-readable JSON. The server can validate and authorise each one, and the
  change log doubles as an audit trail.
- No support for collaborative text editing or ordered lists. If that becomes a requirement,
  embed a Yjs document as a field value rather than replacing this model.
- Invariants that span records (e.g. "stock may not go below zero") cannot be guaranteed while
  offline. Stock can go negative after a merge; the app shows it and the store corrects it with an
  inventory count. This is the honest trade-off of availability during partitions.
