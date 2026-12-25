/**
 * Item pool: weapons, armor, accessories and potions with direct,
 * readable buffs only (no intelligence/stamina-style stats).
 */
import type { LootItemDef } from "../core/loot.js";

export const ITEM_POOL: readonly LootItemDef[] = [
  // Weapons
  { id: "sharp-blade", name: "Острый клинок", icon: "🗡️", slot: "weapon", rarity: "common", price: 60, effect: { type: "damageBonus", amount: 2 } },
  { id: "flame-handle", name: "Пламенная рукоять", icon: "🔥", slot: "weapon", rarity: "rare", price: 140, effect: { type: "damageBonus", amount: 3, damageKind: "fire" } },
  { id: "dragon-claw", name: "Клинок дракона", icon: "🐉", slot: "weapon", rarity: "epic", price: 320, effect: { type: "damageBonus", amount: 4, damageKind: "fire" } },
  { id: "assassin-dagger", name: "Кинжал убийцы", icon: "🗡️", slot: "weapon", rarity: "rare", price: 130, effect: { type: "damageBonus", amount: 3 } },
  // Armor
  { id: "chain-mail", name: "Кольчуга", icon: "🛡️", slot: "armor", rarity: "common", price: 80, effect: { type: "armor", amount: 2 } },
  { id: "guard-plate", name: "Доспех стража", icon: "🛡️", slot: "armor", rarity: "rare", price: 180, effect: { type: "armor", amount: 4 } },
  { id: "towershield", name: "Щит башни", icon: "🏰", slot: "armor", rarity: "epic", price: 320, effect: { type: "armor", amount: 6 } },
  // Accessories
  { id: "healer-amulet", name: "Амулет целителя", icon: "💚", slot: "accessory", rarity: "common", price: 70, effect: { type: "healPower", amount: 4 } },
  { id: "wind-charm", name: "Талисман ветра", icon: "🌀", slot: "accessory", rarity: "rare", price: 120, effect: { type: "movement", amount: 1 } },
  { id: "heart-of-mountain", name: "Сердце горы", icon: "❤️", slot: "accessory", rarity: "rare", price: 150, effect: { type: "maxHp", amount: 12 } },
  { id: "star-talisman", name: "Талисман звезды", icon: "⭐", slot: "accessory", rarity: "rare", price: 110, effect: { type: "initiative", amount: 3 } },
  { id: "mana-stone", name: "Камень маны", icon: "🔮", slot: "accessory", rarity: "epic", price: 260, effect: { type: "resourceMax", amount: 4 } },
  // Potions (consumed in the tavern)
  { id: "minor-potion", name: "Малое зелье", icon: "🧪", slot: "potion", rarity: "common", price: 30, effect: { type: "potionHeal", amount: 15 } },
  { id: "greater-potion", name: "Большое зелье", icon: "⚗️", slot: "potion", rarity: "rare", price: 75, effect: { type: "potionHeal", amount: 35 } },
  // Quest collectible (drops only from dungeon chests)
  { id: "wolf-fang", name: "Клык волка", icon: "🦷", slot: "accessory", rarity: "common", price: 0, effect: { type: "damageBonus", amount: 1 }, questOnly: true },
];

export const ITEM_BY_ID: ReadonlyMap<string, LootItemDef> = new Map(ITEM_POOL.map((i) => [i.id, i] as const));

/** Items sold in the market (everything except quest collectibles). */
export const SHOP_ITEMS: readonly LootItemDef[] = ITEM_POOL.filter((i) => !i.questOnly);
