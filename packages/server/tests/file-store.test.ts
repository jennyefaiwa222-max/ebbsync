import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { formatHlc, type Op } from '@ebbsync/core';
import { FileChangeStore } from '../src/store/file.js';

const dirs: string[] = [];
const tempDir = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ebbsync-'));
  dirs.push(dir);
  return dir;
};
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const op = (n: number, scope = 'shop-1'): Op => {
  const hlc = formatHlc({ wall: 1000 + n, counter: 0, actor: 'a' });
  return {
    kind: 'inc',
    id: hlc,
    hlc,
    actor: 'a',
    scope,
    collection: 'products',
    docId: 'rice',
    field: 'stock',
    delta: -1,
  };
};

describe('FileChangeStore', () => {
  it('persists the log across restarts and skips duplicates', async () => {
    const dir = await tempDir();
    const first = await FileChangeStore.open(dir, { fsync: false });
    await first.append('shop-1', [op(1), op(2)]);
    await first.append('shop-2', [op(3, 'shop-2')]);
    await first.append('shop-1', [op(2), op(4)]); // op(2) is a retry
    await first.close();

    const second = await FileChangeStore.open(dir, { fsync: false });
    expect(await second.head('shop-1')).toBe(3);
    expect(await second.head('shop-2')).toBe(1);
    expect((await second.read('shop-1', 1, 10)).map((e) => e.seq)).toEqual([2, 3]);
    await second.close();
  });

  it('recovers from a torn final line after a crash', async () => {
    const dir = await tempDir();
    const first = await FileChangeStore.open(dir, { fsync: false });
    await first.append('shop-1', [op(1)]);
    await first.close();
    await appendFile(join(dir, 'changes.jsonl'), '{"seq":2,"op":{"kind":"in'); // crash mid-write

    const second = await FileChangeStore.open(dir, { fsync: false });
    expect(await second.head('shop-1')).toBe(1);
    await second.append('shop-1', [op(2)]);
    await second.close();

    const lines = (await readFile(join(dir, 'changes.jsonl'), 'utf8')).trim().split('\n');
    expect(lines.map((l) => JSON.parse(l).seq)).toEqual([1, 2]);
  });
});
