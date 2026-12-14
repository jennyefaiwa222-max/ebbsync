export type {
  Doc,
  DocState,
  FieldState,
  Op,
  SetOp,
  IncOp,
  DelOp,
  Scalar,
  SyncRequest,
  SyncResponse,
} from './types.js';
export { HybridClock, formatHlc, parseHlc, isValidHlc, randomActorId } from './hlc.js';
export {
  applyOp,
  materialize,
  validateOp,
  docKey,
  emptyDoc,
  cloneDoc,
  isDeleted,
  fieldValue,
} from './crdt.js';
export { Replica } from './replica.js';
export type { ReplicaOptions, ChangeEvent, ChangeSource } from './replica.js';
export { SyncClient, SyncError } from './client.js';
export type { SyncClientOptions, SyncResult, SyncStatus } from './client.js';
export type { StorageAdapter, PersistedState, WriteBatch } from './storage/types.js';
export { MemoryStorage } from './storage/memory.js';
export { IndexedDBStorage } from './storage/indexeddb.js';
