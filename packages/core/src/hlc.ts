/**
 * Hybrid logical clock (Kulkarni et al., 2014).
 *
 * Timestamps are strings that sort lexicographically in causal order:
 *   <wall ms, 15 digits>-<counter, 6 digits>-<actor>
 * so they can be compared with `<` and used directly as op ids.
 */

const WALL_DIGITS = 15;
const COUNTER_DIGITS = 6;
const MAX_COUNTER = 10 ** COUNTER_DIGITS - 1;

export interface HlcParts {
  wall: number;
  counter: number;
  actor: string;
}

export function formatHlc({ wall, counter, actor }: HlcParts): string {
  return `${String(wall).padStart(WALL_DIGITS, '0')}-${String(counter).padStart(COUNTER_DIGITS, '0')}-${actor}`;
}

export function parseHlc(hlc: string): HlcParts {
  const first = hlc.indexOf('-');
  const second = hlc.indexOf('-', first + 1);
  if (first !== WALL_DIGITS || second !== WALL_DIGITS + COUNTER_DIGITS + 1) {
    throw new Error(`Invalid HLC timestamp: ${hlc}`);
  }
  const wall = Number(hlc.slice(0, first));
  const counter = Number(hlc.slice(first + 1, second));
  const actor = hlc.slice(second + 1);
  if (!Number.isSafeInteger(wall) || !Number.isSafeInteger(counter) || actor.length === 0) {
    throw new Error(`Invalid HLC timestamp: ${hlc}`);
  }
  return { wall, counter, actor };
}

export function isValidHlc(hlc: unknown): hlc is string {
  if (typeof hlc !== 'string') return false;
  try {
    parseHlc(hlc);
    return true;
  } catch {
    return false;
  }
}

export class HybridClock {
  private wall = 0;
  private counter = 0;

  constructor(
    readonly actor: string,
    private readonly now: () => number = Date.now,
  ) {
    if (!/^[A-Za-z0-9_]{1,64}$/.test(actor)) {
      throw new Error('Actor id must be 1-64 characters of [A-Za-z0-9_]');
    }
  }

  /** Timestamp for a new local event. */
  tick(): string {
    const physical = this.now();
    if (physical > this.wall) {
      this.wall = physical;
      this.counter = 0;
    } else {
      this.bump();
    }
    return formatHlc({ wall: this.wall, counter: this.counter, actor: this.actor });
  }

  /** Advance past a timestamp seen from another replica so later local events sort after it. */
  receive(remote: string): void {
    const r = parseHlc(remote);
    const physical = this.now();
    const wall = Math.max(this.wall, r.wall, physical);
    if (wall === this.wall && wall === r.wall) {
      this.counter = Math.max(this.counter, r.counter);
      this.wall = wall;
      this.bump();
    } else if (wall === this.wall) {
      this.bump();
    } else if (wall === r.wall) {
      this.wall = wall;
      this.counter = r.counter;
      this.bump();
    } else {
      this.wall = wall;
      this.counter = 0;
    }
  }

  /** The latest timestamp issued or seen, without advancing the clock. */
  current(): string {
    return formatHlc({ wall: this.wall, counter: this.counter, actor: this.actor });
  }

  /** Restore the clock after a restart so it never goes backwards. */
  restore(last: string | undefined): void {
    if (!last) return;
    const p = parseHlc(last);
    if (p.wall > this.wall || (p.wall === this.wall && p.counter > this.counter)) {
      this.wall = p.wall;
      this.counter = p.counter;
    }
  }

  private bump(): void {
    if (this.counter >= MAX_COUNTER) {
      // Counter exhausted within one millisecond: borrow the next millisecond.
      this.wall += 1;
      this.counter = 0;
    } else {
      this.counter += 1;
    }
  }
}

/** Random actor id suitable for a new replica. */
export function randomActorId(): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
