/**
 * Save shapes and persistence for the meta profile (heroes, stash, gold,
 * quests) and the active dungeon run. Storage is injected as a minimal
 * key/value interface, so core stays DOM-free; the UI layer passes
 * window.localStorage. Corrupt or mismatched-version data loads as
 * "no save" instead of crashing.
 */
import type { HeroState } from "./progression.js";
import type { QuestState } from "./quests.js";

export const SAVE_VERSION = 1;

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** In-memory storage for tests / non-browser hosts. */
export function createMemoryStorage(): KeyValueStorage & { dump(): Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    dump: () => Object.fromEntries(map),
  };
}

/** Long-lived profile: heroes, stash, gold, quests, statistics. */
export interface MetaSave {
  readonly saveVersion: typeof SAVE_VERSION;
  heroes: HeroState[];
  /** Item definition ids in the stash (not yet equipped). */
  stash: string[];
  gold: number;
  gems: number;
  quests: QuestState[];
  stats: {
    totalRuns: number;
    victories: number;
    defeats: number;
    deepestRoom: number;
  };
}

/** The active dungeon run, resumable after a reload. Hero progress itself lives in meta. */
export interface RunSave {
  readonly saveVersion: typeof SAVE_VERSION;
  readonly seed: number;
  readonly seedInput: string;
  readonly templateId: string;
  readonly difficulty: number;
  /** Hero ids participating in this run. */
  readonly partyIds: readonly string[];
  nextRoomIndex: number;
  readonly completedRoomIds: readonly string[];
}

export function createDefaultMeta(): MetaSave {
  return {
    saveVersion: SAVE_VERSION,
    heroes: [],
    stash: [],
    gold: 250,
    gems: 15,
    quests: [],
    stats: { totalRuns: 0, victories: 0, defeats: 0, deepestRoom: 0 },
  };
}

const META_KEY = "mobra-meta-v1";
const RUN_KEY = "mobra-run-v1";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isMetaSave(value: unknown): value is MetaSave {
  if (!isRecord(value)) return false;
  return (
    value.saveVersion === SAVE_VERSION &&
    Array.isArray(value.heroes) &&
    Array.isArray(value.stash) &&
    typeof value.gold === "number" &&
    typeof value.gems === "number" &&
    Array.isArray(value.quests) &&
    isRecord(value.stats)
  );
}

function isRunSave(value: unknown): value is RunSave {
  if (!isRecord(value)) return false;
  return (
    value.saveVersion === SAVE_VERSION &&
    typeof value.seed === "number" &&
    typeof value.templateId === "string" &&
    typeof value.difficulty === "number" &&
    Array.isArray(value.partyIds) &&
    typeof value.nextRoomIndex === "number" &&
    Array.isArray(value.completedRoomIds)
  );
}

export interface SaveStore {
  loadMeta(): MetaSave;
  saveMeta(meta: MetaSave): void;
  loadRun(): RunSave | null;
  saveRun(run: RunSave): void;
  clearRun(): void;
}

export function createSaveStore(storage: KeyValueStorage): SaveStore {
  const read = (key: string): unknown => {
    try {
      const raw = storage.getItem(key);
      return raw ? (JSON.parse(raw) as unknown) : null;
    } catch {
      return null;
    }
  };
  const write = (key: string, value: unknown): void => {
    try {
      storage.setItem(key, JSON.stringify(value));
    } catch {
      // quota/privacy errors must never break the game loop
    }
  };
  return {
    loadMeta(): MetaSave {
      const parsed = read(META_KEY);
      return isMetaSave(parsed) ? parsed : createDefaultMeta();
    },
    saveMeta(meta: MetaSave): void {
      write(META_KEY, meta);
    },
    loadRun(): RunSave | null {
      const parsed = read(RUN_KEY);
      return isRunSave(parsed) ? parsed : null;
    },
    saveRun(run: RunSave): void {
      write(RUN_KEY, run);
    },
    clearRun(): void {
      try {
        storage.removeItem(RUN_KEY);
      } catch {
        // ignore
      }
    },
  };
}
