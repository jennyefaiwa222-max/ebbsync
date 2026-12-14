# ADR 0004: Keep confirmed state and the outbox separate on the device

- Status: accepted
- Date: 2026-12-05

## Context

Writes apply locally right away (optimistic UI). The server may still reject some of them: no
write permission, malformed data, or a timestamp too far in the future. If local state were a
single merged blob, there would be no way to undo a rejected op.

## Decision

The replica keeps two layers and shows their combination:

- `confirmed`: documents built only from ops the server has acknowledged or sent.
- `pending`: the outbox of local ops, in creation order.
- `view` = `confirmed` + `pending`, maintained incrementally. Because merges are commutative,
  remote ops can be applied to both layers directly without rebuilding.

On acknowledgement, accepted ops move into `confirmed`. Rejected ops are dropped, and only the
documents they touched are rebuilt from `confirmed` + the remaining outbox. The device then
matches what every other device sees.

Persistence uses one storage transaction per change (IndexedDB in the browser), so documents, the
outbox, cursors and the clock can never be saved out of step with each other.

## Consequences

- Rejections are handled correctly and cheaply (only affected documents are rebuilt).
- Each document is stored twice in memory while it has pending changes. That is acceptable for
  record-style data on a device.
- Reads stay synchronous, which keeps UI code simple (`replica.get()` / `replica.list()`).
