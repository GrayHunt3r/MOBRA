/**
 * Procedural dungeon generation from a template + difficulty + seed.
 * Pure and deterministic (seeded RNG only, see rng.ts): a run is a short
 * chain of rooms — combat first, one boss last, elites/shrines between —
 * each with a generated 10x10 arena (obstacles, starting surface patches,
 * clear spawn points). Enemy composition per room is expressed as enemy
 * template ids ("goblin" | "brute" | "boss"); the data layer turns those
 * into actual combat units.
 */
import { createArena } from "./combat.js";
import { createRng, pickRandom, rollInt, seedToUint32 } from "./rng.js";
import { ARENA_HEIGHT, ARENA_WIDTH, type Arena, type Position, type SurfaceKind } from "./types.js";

export { createRng, hashSeed, seedToUint32 } from "./rng.js";

export type RoomKind = "combat" | "elite" | "shrine" | "boss";
export type Difficulty = 1 | 2 | 3;

/** A dungeon skeleton from the data layer: room count and reward scale per difficulty. */
export interface DungeonTemplate {
  readonly id: string;
  readonly name: string;
  /** Normal+elite+shrine rooms before the boss, per difficulty. */
  readonly roomsByDifficulty: Readonly<Record<Difficulty, number>>;
  readonly rewardMultiplierByDifficulty: Readonly<Record<Difficulty, number>>;
}

export interface RoomPlan {
  readonly id: string;
  readonly index: number;
  readonly kind: RoomKind;
  /** Scaling level for this room's enemies (difficulty + depth). */
  readonly enemyLevel: number;
  readonly rewardMultiplier: number;
  readonly arena: Arena;
  readonly playerSpawns: readonly Position[];
  readonly enemySpawns: readonly Position[];
  /** Enemy template ids aligned with enemySpawns ("goblin" | "brute" | "boss"). */
  readonly enemyKinds: readonly string[];
  readonly xpReward: number;
}

export interface DungeonRun {
  readonly seed: number;
  readonly seedInput: string;
  readonly templateId: string;
  readonly difficulty: Difficulty;
  readonly rooms: readonly RoomPlan[];
}

export const PLAYER_SPAWNS: readonly Position[] = [
  { x: 1, y: 1 },
  { x: 1, y: 4 },
];

const SURFACE_KINDS: readonly Exclude<SurfaceKind, "none">[] = ["fire", "ice", "fel"];
const DIRS: readonly Position[] = [
  { x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 },
];

function isNearSpawn(pos: Position, spawns: readonly Position[], radius = 1): boolean {
  return spawns.some((s) => Math.abs(s.x - pos.x) + Math.abs(s.y - pos.y) <= radius);
}

function enemyKindsFor(kind: RoomKind, difficulty: Difficulty, rng: () => number): string[] {
  switch (kind) {
    case "shrine":
      return [];
    case "elite": {
      const kinds = ["brute"];
      if (difficulty >= 2) kinds.push("goblin");
      return kinds;
    }
    case "boss": {
      const kinds = ["boss"];
      const extras = difficulty === 1 ? 1 : difficulty === 2 ? 2 : 2;
      for (let i = 0; i < extras; i++) kinds.push("goblin");
      return kinds;
    }
    default: {
      const count = Math.min(2 + difficulty, rollInt(rng, 2, 4 + difficulty));
      return Array.from({ length: count }, () => "goblin");
    }
  }
}

function xpFor(kind: RoomKind): number {
  switch (kind) {
    case "combat":
      return 30;
    case "elite":
      return 55;
    case "boss":
      return 80;
    case "shrine":
      return 0;
  }
}

function generateRoomArena(
  kind: RoomKind,
  difficulty: Difficulty,
  rng: () => number,
): { arena: Arena; enemySpawns: Position[]; enemyKinds: string[] } {
  const enemyKinds = enemyKindsFor(kind, difficulty, rng);
  const obstacleCount =
    kind === "shrine" ? rollInt(rng, 2, 4) : kind === "elite" ? rollInt(rng, 5, 8) : kind === "boss" ? rollInt(rng, 6, 9) : rollInt(rng, 4, 7);
  const surfaceClusters =
    kind === "shrine" ? 1 : kind === "combat" ? rollInt(rng, 0, 3) : rollInt(rng, 1, 3);

  const occupied = new Set<string>();
  const overrides = new Map<string, { blocked?: boolean; surface?: Exclude<SurfaceKind, "none"> }>();
  const keyOf = (x: number, y: number) => `${x},${y}`;
  for (const spawn of PLAYER_SPAWNS) occupied.add(keyOf(spawn.x, spawn.y));

  const freeTile = (minX: number): Position => {
    for (let attempt = 0; attempt < 300; attempt++) {
      const x = rollInt(rng, minX, ARENA_WIDTH);
      const y = rollInt(rng, 0, ARENA_HEIGHT);
      if (occupied.has(keyOf(x, y)) || isNearSpawn({ x, y }, PLAYER_SPAWNS, 1)) continue;
      return { x, y };
    }
    return { x: ARENA_WIDTH - 1, y: 0 };
  };

  for (let i = 0; i < obstacleCount; i++) {
    const p = freeTile(1);
    occupied.add(keyOf(p.x, p.y));
    overrides.set(keyOf(p.x, p.y), { blocked: true });
  }

  for (let c = 0; c < surfaceClusters; c++) {
    const surface = pickRandom(rng, SURFACE_KINDS);
    const origin = freeTile(1);
    occupied.add(keyOf(origin.x, origin.y));
    const cluster: Position[] = [origin];
    const targetSize = rollInt(rng, 2, 5);
    let guard = 0;
    while (cluster.length < targetSize && guard++ < 40) {
      const from = pickRandom(rng, cluster);
      const dir = pickRandom(rng, DIRS);
      const next = { x: from.x + dir.x, y: from.y + dir.y };
      if (next.x < 0 || next.y < 0 || next.x >= ARENA_WIDTH || next.y >= ARENA_HEIGHT) continue;
      if (occupied.has(keyOf(next.x, next.y)) || isNearSpawn(next, PLAYER_SPAWNS, 1)) continue;
      occupied.add(keyOf(next.x, next.y));
      cluster.push(next);
    }
    for (const t of cluster) overrides.set(keyOf(t.x, t.y), { surface });
  }

  const enemySpawns: Position[] = [];
  for (let i = 0; i < enemyKinds.length; i++) {
    const p = freeTile(7);
    occupied.add(keyOf(p.x, p.y));
    enemySpawns.push(p);
  }

  return { arena: createArena(overrides), enemySpawns, enemyKinds };
}

/** Kind sequence: combat first, boss last, guaranteed elite; shrines sprinkled on longer runs. */
function planRoomKinds(rng: () => number, normalRooms: number): RoomKind[] {
  const middles: RoomKind[] = [];
  for (let i = 0; i < normalRooms; i++) {
    const roll = rng();
    middles.push(roll < 0.5 ? "combat" : roll < 0.72 ? "elite" : "shrine");
  }
  if (middles[0] !== "combat") middles[0] = "combat";
  if (!middles.includes("elite") && middles.length > 1) {
    middles[middles.length - 1] = "elite";
  }
  return [...middles, "boss"];
}

/**
 * Generates a full dungeon run: `template` room count (by difficulty)
 * plus a final boss room. Same seed + template + difficulty always
 * produces the identical run.
 */
export function generateDungeonRun(
  seedInput: string | number,
  template: DungeonTemplate,
  difficulty: Difficulty,
): DungeonRun {
  const seed = seedToUint32(seedInput);
  const rng = createRng(seed);
  const normalRooms = Math.max(2, template.roomsByDifficulty[difficulty]);
  const kinds = planRoomKinds(rng, normalRooms);
  const rewardMultiplier = template.rewardMultiplierByDifficulty[difficulty];

  const rooms: RoomPlan[] = kinds.map((kind, index) => {
    const { arena, enemySpawns, enemyKinds } = generateRoomArena(kind, difficulty, rng);
    return {
      id: `room-${index}`,
      index,
      kind,
      enemyLevel: difficulty + Math.floor(index / 2),
      rewardMultiplier,
      arena,
      playerSpawns: PLAYER_SPAWNS,
      enemySpawns,
      enemyKinds,
      xpReward: Math.round(xpFor(kind) * rewardMultiplier),
    };
  });

  return { seed, seedInput: String(seedInput), templateId: template.id, difficulty, rooms };
}
