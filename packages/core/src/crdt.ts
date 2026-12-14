import { isValidHlc } from './hlc.js';
import type { Doc, DocState, FieldState, Op, Scalar } from './types.js';

/**
 * Merge rules. Every function here is a pure function of the set of ops applied,
 * independent of order and duplicates, so all replicas that saw the same ops agree.
 *
 * - `set`  : last-writer-wins per field, ordered by HLC.
 * - `inc`  : counter; value = latest `set` (or 0) + every increment made after that set.
 *            An inventory count ("set stock to 40") therefore overrides older sales, while sales
 *            recorded after it on other offline devices still count.
 * - `del`  : tombstone; the document is hidden unless a field was written after the delete.
 */

export const docKey = (collection: string, docId: string): string => `${collection}\u0000${docId}`;

export function emptyDoc(op: Pick<Op, 'scope' | 'collection' | 'docId'>): DocState {
  return { scope: op.scope, collection: op.collection, docId: op.docId, fields: {}, deletedHlc: null };
}

export function cloneDoc(doc: DocState): DocState {
  const fields: Record<string, FieldState> = {};
  for (const [name, f] of Object.entries(doc.fields)) {
    fields[name] = {
      ...(f.lww ? { lww: { ...f.lww } } : {}),
      ...(f.incs ? { incs: f.incs.map((i) => ({ ...i })) } : {}),
    };
  }
  return { ...doc, fields };
}

/** Apply one op to a document state in place. Idempotent and commutative. Returns true if state changed. */
export function applyOp(doc: DocState, op: Op): boolean {
  if (op.kind === 'del') {
    if (doc.deletedHlc === null || op.hlc > doc.deletedHlc) {
      doc.deletedHlc = op.hlc;
      return true;
    }
    return false;
  }

  const field = (doc.fields[op.field] ??= {});

  if (op.kind === 'set') {
    if (field.lww && field.lww.hlc >= op.hlc) return false;
    field.lww = { value: op.value, hlc: op.hlc };
    if (field.incs) {
      field.incs = field.incs.filter((i) => i.hlc > op.hlc);
      if (field.incs.length === 0) delete field.incs;
    }
    return true;
  }

  // inc
  if (field.lww && field.lww.hlc >= op.hlc) return false; // superseded by a later set
  const incs = (field.incs ??= []);
  // Keep sorted by hlc so duplicate detection is a binary search.
  let lo = 0;
  let hi = incs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (incs[mid]!.hlc < op.hlc) lo = mid + 1;
    else hi = mid;
  }
  if (incs[lo]?.hlc === op.hlc) return false; // duplicate delivery
  incs.splice(lo, 0, { hlc: op.hlc, delta: op.delta });
  return true;
}

export function fieldValue(field: FieldState): Scalar {
  if (!field.incs || field.incs.length === 0) return field.lww ? field.lww.value : null;
  const base = typeof field.lww?.value === 'number' ? field.lww.value : 0;
  let total = base;
  for (const inc of field.incs) total += inc.delta;
  // Avoid floating point noise from fractional deltas (e.g. 0.1 + 0.2).
  return Math.round(total * 1e9) / 1e9;
}

function latestWrite(doc: DocState): string {
  let latest = '';
  for (const f of Object.values(doc.fields)) {
    if (f.lww && f.lww.hlc > latest) latest = f.lww.hlc;
    const lastInc = f.incs?.[f.incs.length - 1];
    if (lastInc && lastInc.hlc > latest) latest = lastInc.hlc;
  }
  return latest;
}

export function isDeleted(doc: DocState): boolean {
  return doc.deletedHlc !== null && doc.deletedHlc >= latestWrite(doc);
}

/** The application-facing view of a document, or undefined if it is deleted or empty. */
export function materialize(doc: DocState): Doc | undefined {
  if (isDeleted(doc)) return undefined;
  const names = Object.keys(doc.fields);
  if (names.length === 0) return undefined;
  const out: Doc = { id: doc.docId, scope: doc.scope };
  for (const name of names) out[name] = fieldValue(doc.fields[name]!);
  return out;
}

const NAME = /^[A-Za-z0-9_.:-]{1,128}$/;
const RESERVED_FIELDS = new Set(['id', 'scope']);

/** Structural validation for ops received over the network. Returns an error message or null. */
export function validateOp(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return 'op must be an object';
  const op = raw as Record<string, unknown>;
  if (op.kind !== 'set' && op.kind !== 'inc' && op.kind !== 'del') return 'unknown op kind';
  for (const key of ['scope', 'collection', 'docId'] as const) {
    if (typeof op[key] !== 'string' || !NAME.test(op[key])) return `invalid ${key}`;
  }
  if (!isValidHlc(op.hlc)) return 'invalid hlc';
  if (op.id !== op.hlc) return 'id must equal hlc';
  if (typeof op.actor !== 'string' || !op.hlc.endsWith(`-${op.actor}`)) return 'actor does not match hlc';
  if (op.kind === 'del') return null;
  if (typeof op.field !== 'string' || !NAME.test(op.field) || RESERVED_FIELDS.has(op.field)) {
    return 'invalid field';
  }
  if (op.kind === 'inc') {
    return typeof op.delta === 'number' && Number.isFinite(op.delta) ? null : 'invalid delta';
  }
  const v = op.value;
  if (v === null || typeof v === 'boolean') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? null : 'invalid value';
  if (typeof v === 'string') return v.length <= 10_000 ? null : 'value too long';
  return 'invalid value';
}
