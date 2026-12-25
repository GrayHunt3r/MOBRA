/**
 * Loot/chest generation and the roll mechanic. Pure and seeded: the same
 * seed always yields the same chest, so a future co-op mode stays in sync.
 * Item definitions themselves live in the data layer; this module works
 * with a minimal structural item shape.
 */
import { createRng, rollPercent, seedToUint32, type Rng } from "./rng.js";

export type ItemRarity = "common" | "rare" | "epic";

export type ItemEffect =
  | { readonly type: "damageBonus"; readonly amount: number; readonly damageKind?: string }
  | { readonly type: "healPower"; readonly amount: number }
  | { readonly type: "armor"; readonly amount: number }
  | { readonly type: "maxHp"; readonly amount: number }
  | { readonly type: "movement"; readonly amount: number }
  | { readonly type: "initiative"; readonly amount: number }
  | { readonly type: "resourceMax"; readonly amount: number }
  | { readonly type: "gold"; readonly amount: number }
  | { readonly type: "potionHeal"; readonly amount: number }
  | { readonly type: "pendingStatus"; readonly statusId: string; readonly magnitude: number; readonly durationTurns: number };

export type ItemSlot = "weapon" | "armor" | "accessory" | "potion";

export interface LootItemDef {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly slot: ItemSlot;
  readonly rarity: ItemRarity;
  readonly price: number;
  readonly effect: ItemEffect;
  /** Quest/collectible items only drop in dungeon chests that ask for them. */
  readonly questOnly?: boolean;
}

const RARITY_WEIGHT: Record<ItemRarity, number> = {
  common: 60,
  rare: 30,
  epic: 10,
};

export interface ChestOptions {
  /** Normal rooms roll 1 item, elite/boss chests roll 2. */
  readonly count?: number;
  /** Difficulty 1-3: shifts weights toward rare/epic. */
  readonly difficulty?: number;
  /** Include questOnly items (e.g. wolf fangs) in the pool. */
  readonly includeQuestItems?: boolean;
}

/** Deterministic chest contents for a seed: distinct items, rarity-weighted. */
export function generateChestLoot(seed: number, pool: readonly LootItemDef[], options: ChestOptions = {}): LootItemDef[] {
  const rng = createRng((seedToUint32(seed) ^ 0x9e3779b9) >>> 0);
  const count = options.count ?? 1;
  const difficulty = Math.max(1, Math.min(3, options.difficulty ?? 1));
  const candidates = pool.filter((item) => options.includeQuestItems || !item.questOnly);
  const remaining = [...candidates];
  const picks: LootItemDef[] = [];

  const weightOf = (item: LootItemDef): number => {
    const base = RARITY_WEIGHT[item.rarity];
    if (item.rarity === "common") return base / difficulty;
    if (item.rarity === "epic") return base * difficulty;
    return base;
  };

  while (picks.length < count && remaining.length > 0) {
    const total = remaining.reduce((sum, item) => sum + weightOf(item), 0);
    let roll = rng() * total;
    let idx = remaining.length - 1;
    for (let i = 0; i < remaining.length; i++) {
      const item = remaining[i];
      if (!item) break;
      roll -= weightOf(item);
      if (roll <= 0) {
        idx = i;
        break;
      }
    }
    const [item] = remaining.splice(idx, 1);
    if (item) picks.push(item);
  }
  return picks;
}

/** One loot roll in [1, 100] for a hero on a chest item. Deterministic per (seed, item, hero). */
export function rollForItem(seed: number, itemId: string, heroId: string): number {
  const rng: Rng = createRng((seedToUint32(seed) ^ seedToUint32(`${itemId}:${heroId}`)) >>> 0);
  return rollPercent(rng);
}

/** Human-readable effect line (UI renders it verbatim). */
export function describeItemEffect(item: LootItemDef): string {
  const e = item.effect;
  switch (e.type) {
    case "damageBonus":
      return e.damageKind ? `+${e.amount} к урону (${e.damageKind})` : `+${e.amount} к урону`;
    case "healPower":
      return `+${e.amount} к силе исцеления`;
    case "armor":
      return `+${e.amount} к броне`;
    case "maxHp":
      return `+${e.amount} к макс. HP`;
    case "movement":
      return `+${e.amount} к ходу`;
    case "initiative":
      return `+${e.amount} к инициативе`;
    case "resourceMax":
      return `+${e.amount} к макс. ресурсу`;
    case "gold":
      return `+${e.amount} золота`;
    case "potionHeal":
      return `Восстанавливает ${e.amount} HP`;
    case "pendingStatus":
      return `В следующем бою: ${e.statusId} (${e.magnitude}) на ${e.durationTurns} хода`;
  }
}
