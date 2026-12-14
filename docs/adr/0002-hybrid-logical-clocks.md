# ADR 0002: Hybrid logical clocks for ordering, with a server-side skew limit

- Status: accepted
- Date: 2026-12-05

## Context

Last-writer-wins needs a total order over writes from devices whose clocks disagree. Cheap
Android phones in the field are often minutes or hours off, and users change the time by hand.

- Wall-clock timestamps alone: a device with a fast clock wins every conflict.
- Lamport clocks alone: correct causally, but "last" stops meaning anything a person would
  recognise, and timestamps are useless for debugging.
- Vector clocks: detect concurrency precisely but grow with the number of devices.

## Decision

Use a **hybrid logical clock** (Kulkarni et al., 2014). Each timestamp is
`<wall ms>-<counter>-<actor id>`, zero-padded so plain string comparison gives the total order.
The actor id breaks ties. The op id is its timestamp, so ids are unique and sortable for free.

- Local events: `wall = max(last wall, now)`; the counter breaks ties within a millisecond.
- Receiving remote ops advances the local clock past them, so a device's next write always sorts
  after everything it has seen (causality is preserved).
- The last timestamp is persisted, so a restart, or a clock moved backwards, never reuses or
  reorders timestamps.
- **The server rejects ops more than `EBB_MAX_CLOCK_SKEW_MS` (default 10 min) in the future.** The
  device rolls them back. This stops one badly-set device from silently winning every conflict for
  as long as its clock is wrong.

## Consequences

- Timestamps stay close to real time, so the change log is readable.
- A device whose clock is far ahead cannot write until its clock is fixed. That is a visible,
  recoverable failure rather than silent data loss for everyone else. A future improvement is for
  the server to return its time so the client can warn the user.
- The scheme needs no coordination and no per-device state on the server.
