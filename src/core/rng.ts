/**
 * Deterministic seed RNG for the whole core. No Math.random anywhere in
 * src/core: the same seed always reproduces the same stream, which keeps
 * runs reproducible (and a future co-op mode in sync).
 */

export type Rng = () => number;

/** FNV-1a hash of a seed string into a uint32. */
export function hashSeed(input: string | number): number {
  const s = String(input);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** mulberry32 PRNG: deterministic stream of floats in [0, 1). */
export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedToUint32(seed: string | number): number {
  return (typeof seed === "number" ? Math.floor(seed) : hashSeed(seed)) >>> 0;
}

/** Integer in [minInclusive, maxExclusive). */
export function rollInt(rng: () => number, minInclusive: number, maxExclusive: number): number {
  return minInclusive + Math.floor(rng() * (maxExclusive - minInclusive));
}

/** Integer in [1, 100] — the loot-roll range. */
export function rollPercent(rng: () => number): number {
  return 1 + Math.floor(rng() * 100);
}

export function pickRandom<T>(rng: () => number, items: readonly T[]): T {
  const item = items[Math.floor(rng() * items.length)];
  return item as T;
}

/** Fisher-Yates shuffle driven by the given rng (returns a new array). */
export function shuffled<T>(rng: () => number, items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const a = arr[i];
    const b = arr[j];
    if (a !== undefined && b !== undefined) {
      arr[i] = b;
      arr[j] = a;
    }
  }
  return arr;
}
