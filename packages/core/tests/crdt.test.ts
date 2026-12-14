import { describe, expect, it } from 'vitest';
import { applyOp, emptyDoc, materialize, validateOp } from '../src/crdt.js';
import { formatHlc } from '../src/hlc.js';
import type { Op, Scalar } from '../src/types.js';

let seq = 0;
const at = (wall: number, actor = 'a'): string => formatHlc({ wall, counter: seq++ % 1000, actor });

const base = { scope: 'shop', collection: 'products', docId: 'rice' };
const set = (hlc: string, field: string, value: Scalar): Op => ({
  ...base,
  kind: 'set',
  id: hlc,
  hlc,
  actor: hlc.split('-')[2]!,
  field,
  value,
});
const inc = (hlc: string, field: string, delta: number): Op => ({
  ...base,
  kind: 'inc',
  id: hlc,
  hlc,
  actor: hlc.split('-')[2]!,
  field,
  delta,
});
const del = (hlc: string): Op => ({ ...base, kind: 'del', id: hlc, hlc, actor: hlc.split('-')[2]! });

const run = (ops: Op[]) => {
  const doc = emptyDoc(base);
  for (const op of ops) applyOp(doc, op);
  return materialize(doc);
};

describe('merge rules', () => {
  it('last writer wins per field, independent of arrival order', () => {
    const a = set(at(100, 'a'), 'price', 10);
    const b = set(at(200, 'b'), 'price', 12);
    expect(run([a, b])?.price).toBe(12);
    expect(run([b, a])?.price).toBe(12);
  });

  it('keeps concurrent edits to different fields', () => {
    const doc = run([set(at(100, 'a'), 'price', 10), set(at(100, 'b'), 'name', 'Rice 5kg')]);
    expect(doc).toMatchObject({ price: 10, name: 'Rice 5kg' });
  });

  it('counts every concurrent increment exactly once', () => {
    const ops = [
      set(at(100), 'stock', 20),
      inc(at(200, 'a'), 'stock', -1),
      inc(at(200, 'b'), 'stock', -2),
      inc(at(300, 'c'), 'stock', 5),
    ];
    expect(run(ops)?.stock).toBe(22);
    expect(run([...ops, ...ops].reverse())?.stock).toBe(22); // duplicates + reordering
  });

  it('a stocktake overrides older sales but keeps sales made after it', () => {
    const saleBefore = inc(at(100, 'a'), 'stock', -3);
    const stocktake = set(at(200, 'b'), 'stock', 40);
    const saleAfter = inc(at(300, 'c'), 'stock', -1);
    expect(run([saleBefore, stocktake, saleAfter])?.stock).toBe(39);
    expect(run([saleAfter, saleBefore, stocktake])?.stock).toBe(39);
  });

  it('delete hides the doc unless a field is written afterwards', () => {
    const create = set(at(100), 'name', 'Rice');
    const remove = del(at(200));
    expect(run([create, remove])).toBeUndefined();
    expect(run([remove, create])).toBeUndefined();
    expect(run([create, remove, set(at(300), 'name', 'Rice (restocked)')])?.name).toBe('Rice (restocked)');
  });
});

describe('convergence (randomised)', () => {
  // Small deterministic PRNG so failures are reproducible.
  const mulberry32 = (seed: number) => () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it('replicas that receive the same ops in any order with duplicates end up identical', () => {
    for (let trial = 0; trial < 200; trial++) {
      const rand = mulberry32(trial);
      const ops: Op[] = [];
      for (let i = 0; i < 40; i++) {
        const hlc = formatHlc({
          wall: Math.floor(rand() * 20),
          counter: i,
          actor: ['a', 'b', 'c'][Math.floor(rand() * 3)]!,
        });
        const r = rand();
        if (r < 0.4) ops.push(set(hlc, rand() < 0.5 ? 'stock' : 'price', Math.floor(rand() * 100)));
        else if (r < 0.9) ops.push(inc(hlc, 'stock', Math.floor(rand() * 7) - 3));
        else ops.push(del(hlc));
      }
      const shuffled = () => {
        const copy = [...ops, ...ops.filter(() => rand() < 0.3)];
        for (let i = copy.length - 1; i > 0; i--) {
          const j = Math.floor(rand() * (i + 1));
          [copy[i], copy[j]] = [copy[j]!, copy[i]!];
        }
        return copy;
      };
      const expected = run(ops);
      for (let r = 0; r < 3; r++) expect(run(shuffled())).toEqual(expected);
    }
  });
});

describe('validateOp', () => {
  it('accepts well-formed ops', () => {
    expect(validateOp(set(at(1), 'price', 5))).toBeNull();
    expect(validateOp(inc(at(1), 'stock', -1))).toBeNull();
    expect(validateOp(del(at(1)))).toBeNull();
  });

  it('rejects malformed ops', () => {
    const good = set(at(1, 'a'), 'price', 5);
    expect(validateOp({ ...good, kind: 'drop' })).toMatch(/kind/);
    expect(validateOp({ ...good, field: 'id' })).toMatch(/field/);
    expect(validateOp({ ...good, value: { nested: true } })).toMatch(/value/);
    expect(validateOp({ ...good, actor: 'b' })).toMatch(/actor/);
    expect(validateOp({ ...good, id: 'other' })).toMatch(/id/);
    expect(validateOp({ ...good, scope: '../etc' })).toMatch(/scope/);
    expect(validateOp({ ...inc(at(1), 'stock', 1), delta: Infinity })).toMatch(/delta/);
  });
});
