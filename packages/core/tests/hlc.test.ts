import { describe, expect, it } from 'vitest';
import { HybridClock, formatHlc, isValidHlc, parseHlc } from '../src/hlc.js';

describe('HybridClock', () => {
  it('issues strictly increasing timestamps even when the wall clock stalls', () => {
    const clock = new HybridClock('a', () => 1000);
    const a = clock.tick();
    const b = clock.tick();
    const c = clock.tick();
    expect(a < b && b < c).toBe(true);
  });

  it('never goes backwards when the wall clock does', () => {
    let now = 5000;
    const clock = new HybridClock('a', () => now);
    const before = clock.tick();
    now = 1000; // user changed the device time
    expect(clock.tick() > before).toBe(true);
  });

  it('orders local events after remote events it has seen', () => {
    const fast = new HybridClock('fast', () => 9_000);
    const slow = new HybridClock('slow', () => 1_000);
    const remote = fast.tick();
    slow.receive(remote);
    expect(slow.tick() > remote).toBe(true);
  });

  it('restores from a persisted timestamp', () => {
    const clock = new HybridClock('a', () => 10);
    clock.restore(formatHlc({ wall: 500, counter: 3, actor: 'a' }));
    expect(parseHlc(clock.tick())).toEqual({ wall: 500, counter: 4, actor: 'a' });
  });

  it('round-trips format and parse', () => {
    const parts = { wall: 1_733_400_000_000, counter: 42, actor: 'device_1' };
    expect(parseHlc(formatHlc(parts))).toEqual(parts);
    expect(isValidHlc('nope')).toBe(false);
  });

  it('rejects actor ids that would break the format', () => {
    expect(() => new HybridClock('has-dash')).toThrow();
  });
});
