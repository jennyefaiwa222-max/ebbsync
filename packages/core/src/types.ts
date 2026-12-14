/** A value a field can hold. Nested objects are deliberately not supported: model them as fields. */
export type Scalar = string | number | boolean | null;

interface OpBase {
  /** Unique id. Equal to the op's HLC timestamp, which already contains the actor id. */
  id: string;
  /** Partition key used for partial sync and permissions (e.g. a shop or a team). */
  scope: string;
  collection: string;
  docId: string;
  /** Hybrid logical clock timestamp; total order across all replicas. */
  hlc: string;
  /** Replica that created the op. */
  actor: string;
}

/** Last-writer-wins assignment of one field. */
export interface SetOp extends OpBase {
  kind: 'set';
  field: string;
  value: Scalar;
}

/** Commutative counter change. Concurrent increments all count. */
export interface IncOp extends OpBase {
  kind: 'inc';
  field: string;
  delta: number;
}

/** Tombstone for the whole document. */
export interface DelOp extends OpBase {
  kind: 'del';
}

export type Op = SetOp | IncOp | DelOp;

/** Internal CRDT state of one field. */
export interface FieldState {
  /** Latest assignment (LWW register). */
  lww?: { value: Scalar; hlc: string };
  /** Counter increments newer than `lww`; older ones can never matter again and are pruned. */
  incs?: { hlc: string; delta: number }[];
}

/** Internal CRDT state of one document. */
export interface DocState {
  scope: string;
  collection: string;
  docId: string;
  fields: Record<string, FieldState>;
  deletedHlc: string | null;
}

/** A document as the application sees it. */
export type Doc = { id: string; scope: string } & Record<string, Scalar>;

/** Body of POST /v1/sync. */
export interface SyncRequest {
  actor: string;
  /** Last server sequence number seen, per scope. 0 = from the beginning. */
  cursors: Record<string, number>;
  ops: Op[];
}

export interface SyncResponse {
  cursors: Record<string, number>;
  ops: Op[];
  accepted: string[];
  rejected: { id: string; reason: string }[];
  /** True when more ops are waiting on the server; the client should call again. */
  more: boolean;
}
