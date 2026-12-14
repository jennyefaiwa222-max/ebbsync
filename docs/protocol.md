# Sync protocol (v1)

All endpoints except `/healthz` need `Authorization: Bearer <token>`. Bodies are JSON. Request
bodies may be gzip-compressed (`Content-Encoding: gzip`); responses over 1 KB are gzipped when the
client sends `Accept-Encoding: gzip`.

## Op

```jsonc
{
  "kind": "set", // "set" | "inc" | "del"
  "id": "001733400000000-000000-register_a", // equals hlc
  "hlc": "001733400000000-000000-register_a", // <wall ms 15 digits>-<counter 6 digits>-<actor>
  "actor": "register_a",
  "scope": "shop-1",
  "collection": "products",
  "docId": "milk-gallon",
  "field": "price", // not on "del"
  "value": 4.29, // "set" only: string | number | boolean | null
  // "delta": -1          // "inc" only
}
```

## POST /v1/sync

Push the outbox and pull new changes in one round trip.

Request:

```json
{ "actor": "register_a", "cursors": { "shop-1": 120 }, "ops": [] }
```

Response:

```json
{
  "accepted": ["001733400000000-000000-register_a"],
  "rejected": [{ "id": "…", "reason": "forbidden: no write access to scope" }],
  "ops": [],
  "cursors": { "shop-1": 134 },
  "more": false
}
```

- Each op is validated and authorised on its own; one bad op doesn't fail the batch.
- Requesting a cursor for a scope the token cannot read returns `403`.
- Retrying is always safe: already-stored ops are accepted again and not duplicated.
- When `more` is true, call again with the new cursors.

Errors: `400` invalid body, `401` bad token, `403` scope not readable, `413` body too large,
`415` unsupported encoding.

## GET /v1/log/:scope?after=0&limit=100

The append-only change history of a scope (needs read access). `limit` max 1000.

```json
{ "head": 134, "entries": [{ "seq": 1, "op": {} }] }
```

## GET /healthz

`{ "ok": true }`, no auth. Used by Docker and load balancers.
